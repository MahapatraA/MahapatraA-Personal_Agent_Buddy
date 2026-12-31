import { and,eq,gt } from 'drizzle-orm';
import { agentToolContexts } from '../db/schema';
import { ModelBudget } from '../ai/budget';
import {assertChatConsent,registerConsentRun,type ChatConsent} from './chat-consent';
import { getFreshContext } from '../briefings/fresh-context';
import { BriefingRepository } from '../briefings/repository';
import type {BriefingReference} from '../briefings/reference';
import type { ToolResultContext } from '../agents/tool-context';
import { CommandRouter } from '../agents/commands';
import { planRequest, planMarker, executeBatch, restrictUnifiedBriefingPlan } from '../agents/planner';
import { resolveSemanticIntent } from '../agents/semantic-intent';
import { classifyFreshness } from '../integrations/web-search/freshness';
import { WebSearchService } from '../integrations/web-search/service';
import { elapsed, startTimer, telemetry } from '../observability/telemetry';
import { ApprovalRepository } from '../approvals/repository';
import { jobsConfig } from '../jobs/config';
import { MemoryRepository,memoryFingerprint,recallMemory } from '../memory/repository';
import { AgentError, AgentOrchestrator, type AgentEvent } from '../agents/orchestrator';
import { createAIProvider } from '../ai/provider.factory';
import { AIProviderError, type AIProvider } from '../ai/types';
import { createBuiltinRegistry } from '../tools/builtin';
import { getDatabase } from '../db/client';
import { beginRun, finishRun, type FinishRun, type RunMetrics } from '../repositories/conversation.repository';
import type { Message } from '../db/schema';

export function boundedHistory(items: Message[]) {
  // Include complete user/assistant turns only, newest first within the budget.
  const selected: Message[] = [];
  let chars = 0;
  for (let i = items.length - 1; i >= 1 && selected.length < 4; i -= 2) {
    const assistant = items[i];
    const user = items[i - 1];
    if (assistant.role !== 'assistant' || user.role !== 'user' || assistant.runId !== user.runId) break;
    const size = assistant.content.length + user.content.length;
    if (chars + size > 6000) break;
    selected.unshift(user, assistant);
    chars += size;
  }
  return selected.map(({ role, content }) => ({ role, content }));
}
export class ChatService {
  constructor(private readonly providerFactory: () => AIProvider = createAIProvider, private readonly commands = new CommandRouter(),
    private readonly web = new WebSearchService(providerFactory)) {}
  async send(input: { userId: string; conversationId: string; requestId: string; message: string; useMemory?: boolean; allowActions?: boolean; deviceTimezone?: string; briefingActionOnly?: boolean; briefingUnified?: boolean; briefingReference?: BriefingReference; queryContinuation?:string; briefingGmailSnapshot?:{day:string;slot:string}; consent?:ChatConsent; signal?: AbortSignal },
    event: (name: string, data: unknown) => void = () => undefined) {
    const db = getDatabase();
    const started = await beginRun(db, input.userId, input.conversationId, input.requestId, input.message, input.useMemory ?? false, input.allowActions ?? false, null, true, input.briefingActionOnly === true, input.briefingUnified === true,input.briefingReference,input.deviceTimezone,input.queryContinuation,input.consent,input.briefingGmailSnapshot);
    if (started.replayed) {
      if(input.briefingUnified&&!input.briefingReference&&(started.run.localCommand==='gmail'||started.run.localCommand==='calendar')){
        const context=await getFreshContext(db,input.userId,input.conversationId,started.run.id,new Date(),input.consent?.sessionId);
        if(context)return {...started,freshQuery:context.context.kind==='gmail'?'email' as const:'event' as const};
        if(started.run.localCommand==='gmail'||input.queryContinuation||input.message.match(/^(?:show|list|check|read|what)/i))
          return {...started,freshQuery:started.run.localCommand==='gmail'?'email' as const:'event' as const,
            message:started.message?{...started.message,content:'Query result expired or authorization changed. Repeat the query.'}:null};
      }
      if((input.briefingUnified||input.briefingActionOnly)&&started.run.status==='completed'){
        const [context]=await db.select({context:agentToolContexts.context}).from(agentToolContexts).where(and(eq(agentToolContexts.runId,started.run.id),gt(agentToolContexts.expiresAt,new Date())));
        if(context?.context.kind==='email-draft')return {...started,emailDraftPending:true as const};
      }
      return started;
    }
    const registered=registerConsentRun(started.run.id,input.userId,input.consent,input.signal);
    input={...input,signal:registered.signal};
    let plan = started.plan ?? planRequest(input.message);
    const originalPlan = plan;
    const runId = started.run.id;
    const timer = startTimer();
    const modelFactory = new ModelBudget().wrap(this.providerFactory);
    const notify = (name: string, data: unknown) => { try { event(name, data); } catch { /* transport failure cannot invalidate persistence */ } };
    notify('accepted', { runId });
    let providerCalls = 0, toolCalls = 0, usageReports = 0, inputTokens = 0, outputTokens = 0;
    const emit = (e: AgentEvent) => {
      if (e.kind === 'step') providerCalls++;
      if (e.kind === 'tool') {
        toolCalls++;
        telemetry.record('agent_tool', e.tool ?? 'unknown', e.ok ? 'ok' : 'rejected', { runId });
      }
      if (e.kind === 'usage') { usageReports++; inputTokens += e.inputTokens ?? 0; outputTokens += e.outputTokens ?? 0; }
      if (e.kind === 'step' || e.kind === 'tool') notify(e.kind, e);
    };
    let finish: FinishRun;
    let toolContext: ToolResultContext | undefined;
    let freshRevision:string|undefined;
    let memorySnapshot:{query:string;fingerprint:string}|undefined;
    let freshQuery:'email'|'event'|undefined;
    try {
      await assertChatConsent(db,input.userId,input.consent);
      input.signal?.throwIfAborted();
      if (!input.briefingActionOnly && !input.briefingReference && !input.queryContinuation&&!input.briefingGmailSnapshot) plan = await resolveSemanticIntent(plan, input.message, modelFactory,
        () => emit({ kind: 'step', runId, step: 1 }),
        usage => emit({ kind: 'usage', runId, step: 1, ...usage }), input.signal);
      // Existing local, context and explicit search decisions win. A second,
      // isolated classifier is only considered for unmatched public freshness cues.
      if (!input.briefingActionOnly && plan.kind === 'chat') {
        const web = await classifyFreshness(input.message, modelFactory,
          () => emit({ kind: 'step', runId, step: 1 }),
          usage => emit({ kind: 'usage', runId, step: 1, ...usage }), input.signal);
        if (web) plan = { kind: 'single', command: web };
      }
      if (input.briefingUnified) {
        const restricted = restrictUnifiedBriefingPlan(plan);
        if (restricted !== plan) plan = restricted;
        if (plan.kind === 'single') {
          const c = plan.command;
          const privateRead = c.kind === 'gmail' || c.kind === 'briefing' || c.kind === 'calendar' && !c.eventRequest && !c.draftTitle;
          if (privateRead) {
            if(c.kind==='gmail'||c.kind==='calendar')freshQuery=c.kind==='gmail'?'email':'event';
            const settings = await new BriefingRepository(() => db).freshSettings(input.userId);
            if (!settings || c.kind === 'gmail' && (!settings.includeGmail||c.continuation?.sourceRevision&&c.continuation.sourceRevision!==settings.revision) || c.kind === 'calendar' && !settings.includeCalendar)
              plan = { kind: 'clarify', content: 'This private source is not authorized for this briefing. Enable it in Briefings first. Nothing was scheduled or accessed.' };
            else if(c.kind==='gmail'||c.kind==='calendar')freshRevision=settings.revision;
          }
        }
      }
      const command = plan.kind === 'single' ? plan.command : null;
      if(plan.kind==='clarify'&&plan.saved)toolContext=plan.saved;
      if(plan.kind==='clarify'&&plan.fields){
        if(input.allowActions&&input.consent?.actions)
          toolContext={kind:'proposal-fields',fields:plan.fields,sessionId:input.consent.sessionId,actionsGrant:input.consent.actions,zone:input.deviceTimezone??'UTC'};
        else plan={kind:'clarify',content:'Enable Actions and repeat the request. Nothing was scheduled.'};
      }
      if(plan.kind==='clarify'&&plan.readContext&&!input.briefingUnified&&!input.briefingActionOnly)toolContext=plan.readContext;
      if(plan.kind==='clarify'&&plan.emailDraft&&plan.ordinaryEmail&&input.consent?.actions&&input.allowActions&&!input.briefingUnified&&!input.briefingActionOnly)
        toolContext={kind:'email-draft',draft:plan.emailDraft,ordinary:plan.ordinaryEmail,sessionId:input.consent.sessionId,actionsGrant:input.consent.actions,zone:plan.emailZone??input.deviceTimezone??'UTC'};
      if(plan.kind==='clarify'&&plan.emailDraft&&plan.emailReference&&plan.emailRevision&&input.consent?.actions&&input.allowActions)
        toolContext={kind:'email-draft',draft:plan.emailDraft,reference:plan.emailReference,sessionId:input.consent.sessionId,actionsGrant:input.consent.actions,zone:plan.emailZone??input.deviceTimezone??'UTC',revision:plan.emailRevision};
      if (plan.kind === 'clarify' || plan.kind === 'batch') {
        const content = plan.kind === 'clarify' ? plan.content : await executeBatch(plan.commands, (task, signal) => {
          toolCalls++;
          return this.commands.execute(task, input.userId, signal, { id: runId, allowActions: false, ...(input.deviceTimezone ? { deviceTimezone: input.deviceTimezone } : {}) });
        }, input.signal);
        finish = input.signal?.aborted ? { status: 'cancelled', errorCode: 'cancelled' } : { status: 'completed', content };
      } else if (command?.kind === 'web') {
        // Public web search receives only the current user-authored public query. No memory, private integrations,
        // history, action proposals or credentials are supplied to the summarization model.
        const content = await this.web.answer(command.query, input.signal, e => {
          if (e.kind === 'search') emit({ kind: 'tool', runId, step: 1, tool: 'web_search', ok: e.ok });
          else if (e.kind === 'provider') emit({ kind: 'step', runId, step: 1 });
          else emit({ kind: 'usage', runId, step: 1, ...e.usage });
        }, 'text', modelFactory);
        finish = input.signal?.aborted ? { status: 'cancelled', errorCode: 'cancelled' } : { status: 'completed', content };
      } else if (command) {
        await assertChatConsent(db,input.userId,input.consent);
        input.signal?.throwIfAborted();
        // Local tool responses are persisted in a marked run and excluded from all later LLM context.
        toolCalls++; // One backend command dispatch, regardless of adapter availability.
        const content = await this.commands.execute(command, input.userId, input.signal, { id: runId, allowActions: (plan === originalPlan || plan.kind==='single'&&plan.semanticProposal===true) && (input.allowActions ?? false), freshRevision,onContext: context => { toolContext = context; }, ...(input.deviceTimezone ? { deviceTimezone: input.deviceTimezone } : {}) });
        finish = input.signal?.aborted ? { status: 'cancelled', errorCode: 'cancelled' } : { status: 'completed', content };
      } else {
        const approvals = new ApprovalRepository(() => db);
        const proposalTools = input.allowActions && !input.briefingUnified && !input.briefingActionOnly ? ['memory_store', ...(jobsConfig() ? ['schedule_reminder'] : [])] : [];
        const agent = new AgentOrchestrator(modelFactory(), createBuiltinRegistry(), emit, (call, payload, ctx) => {
          ctx.signal.throwIfAborted();
          return approvals.propose(ctx.userId, ctx.runId, call.id, call.name, payload);
        });
        await assertChatConsent(db,input.userId,input.consent);
        input.signal?.throwIfAborted();
        const memory = input.useMemory ? await new MemoryRepository(() => db).recall(input.userId, input.message) : [];
        if(input.useMemory)memorySnapshot={query:input.message,fingerprint:memoryFingerprint(memory)};
        const checkContext=input.useMemory?async()=>{
          await assertChatConsent(db,input.userId,input.consent);
          if(memoryFingerprint(await recallMemory(db,input.userId,input.message))!==memorySnapshot!.fingerprint)throw new AgentError('cancelled');
        }:undefined;
        await assertChatConsent(db,input.userId,input.consent);
        input.signal?.throwIfAborted();
        const result = await agent.run({ userId: input.userId, message: input.message, runId,
          history: boundedHistory(started.history), memory,checkContext, allowedTools: ['current_time', ...proposalTools], proposalTools, signal: input.signal });
        finish = input.signal?.aborted ? { status: 'cancelled', errorCode: 'cancelled' } : { status: 'completed', content: result.content };
      }
    } catch (error) {
      const code = input.signal?.aborted ? 'cancelled' : error instanceof AgentError ? error.code : error instanceof AIProviderError && error.code === 'configuration' ? 'provider_unconfigured' : 'provider_failed';
      finish = { status: code === 'cancelled' ? 'cancelled' : 'failed', errorCode: code };
    }
    const usageKnown = providerCalls > 0 && usageReports === providerCalls;
    const metrics: RunMetrics = { providerCalls, toolCalls, inputTokens: plan.kind !== 'chat' && providerCalls === 0 ? 0 : usageKnown ? inputTokens : null, outputTokens: plan.kind !== 'chat' && providerCalls === 0 ? 0 : usageKnown ? outputTokens : null };
    const fields = { runId, ...metrics, code: finish.status === 'completed' ? undefined : finish.errorCode };
    try {
      const saved = await finishRun(db, input.userId, input.conversationId, runId, finish, metrics, plan !== originalPlan ? planMarker(plan) ?? undefined : undefined, toolContext,freshQuery,memorySnapshot);
      telemetry.record('agent_run', 'chat', saved.run.status === 'completed' ? 'ok' : saved.run.status === 'cancelled' ? 'cancelled' : 'failed',
        { ...fields, code: saved.run.errorCode ?? undefined, duration: elapsed(timer) });
      return {...saved,...(freshQuery?{freshQuery}:{}),...(saved.run.status==='completed'&&toolContext?.kind==='email-draft'?{emailDraftPending:true as const}:{})};
    } catch (error) {
      telemetry.record('agent_run', 'chat', 'persistence_failed', { ...fields, duration: elapsed(timer) });
      throw error;
    } finally {registered.release();}
  }
}
