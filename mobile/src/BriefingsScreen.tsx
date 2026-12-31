import { LocalTiming } from './local-timing';
import { reviewTiming } from './review-timing';
import { eventAlarm } from './event-alarm';
import React, { useCallback, useRef, useState } from 'react';
import { Alert, AppState, Modal, Platform, StyleSheet, View } from 'react-native';
import { Button, Switch, Text, TextInput, PageScroll as ScrollView, Notice, Busy } from './ui';
import { palette } from './ux';
import { useFocusEffect } from '@react-navigation/native';
import { deviceTimezone, validScheduleTimezone, wallTimeLabel, nextRunLabel } from './schedule-display';
import { voice } from './native-voice';
import * as Crypto from 'expo-crypto';
import { VoiceConversation } from './voice-conversation';
import { approvalAlarmDetail, approvalAuthority, decideWithAlarm, isDeviceReminder } from './approval-alarm';
import { collectLocalBriefing, configureLocalCalls, localCallsEnabled } from './briefing-local';
import { contextualRead, readSelection, type BriefingSelection } from './briefing-context';
import { authorizedSnapshot, resolveBriefingMeaning, semanticContext, snapshotKey, type SelectionHistory } from './briefing-semantic';
import { missedCallDevice, telephony, dialerPreview } from './native-telephony';
import { assistantNative } from './native-assistant';
import { preferenceOrigin } from './session';
import { applyQueryResult,queryIntent,isQueryPage,bareOrdinalIndex,latestOrdinal,type QueryKind,type QuerySources } from './briefing-query-context';
import { briefingFollowup, contextualActionIntent, emailSlot } from './briefing-followup';
import { briefingNarration, spokenGmailIndices, briefingEmailPresentation, briefingTopic, isBriefingStop } from './briefing-voice';
import { briefingAlarm, noAlarm, matchAlarmBriefing, type AlarmInvitation } from './briefing-alarm';
import { type Approval, type BuddyApi, type Briefing, type BriefingSettings, type ChatInput } from './api';

export default function BriefingsScreen({ api, owner, alarm, invite, openChat, isCurrentOwner }: { api: BuddyApi; owner: string; alarm?: AlarmInvitation; invite?: string; isCurrentOwner: () => boolean; openChat: (question: string, conversationId: string | undefined, current: () => boolean) => Promise<void> }) {
  const [settings, setSettings] = useState<BriefingSettings>({ enabled: false, time: '08:00', times: ['08:00'], voiceCall: false, timezone: deviceTimezone(), push: false, includeGmail: true, includeGmailDigest: false, includeCalendar: false, includeJobs: false });
  const [alarmStatus, setAlarmStatus] = useState(noAlarm);
  const [saved, setSaved] = useState<BriefingSettings | null>(null);
  const [localCalls, setLocalCalls] = useState(false);
  const selected = useRef<BriefingSelection | undefined>(undefined);
  const selectionHistory=useRef<SelectionHistory>({});
  const querySources=useRef<QuerySources>({});
  const latestQuery=useRef<QueryKind|undefined>(undefined);
  const ordinalFocus=useRef<BriefingSelection['kind']|undefined>(undefined);
  const resetQueries=()=>{timing.current.reset();pendingDraftReference.current=undefined;querySources.current={};latestQuery.current=undefined;ordinalFocus.current=undefined;};
  const select=(choice:BriefingSelection)=>{timing.current.reset();pendingDraftReference.current=undefined;selected.current=choice;ordinalFocus.current=choice.kind;selectionHistory.current[choice.kind]=choice.index;};
  const pendingTurn=useRef<{key:string;id:string;page?:{kind:QueryKind;text:string;runId:string};saved?:{text:string;snapshot:{day:string;slot:string}}}|undefined>(undefined);
  const collecting = useRef(false);
  const [waitingAlarm, setWaitingAlarm] = useState(false);
  const alarmConsumed = useRef<string | undefined>(undefined);
  const alarmPoll = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [available, setAvailable] = useState(false);
  const [nextRun, setNextRun] = useState<string | null>(null);
  const [savedTimezone, setSavedTimezone] = useState(deviceTimezone());
  const [items, setItems] = useState<Briefing[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const lock = useRef(false), focused = useRef(false), consumedInvite = useRef<string | undefined>(undefined), generation = useRef(0);
  const [invitation, setInvitation] = useState<Briefing | null>(null);
  const [talking, setTalking] = useState<Briefing | null>(null);
  const [question, setQuestion] = useState('');
  const [voiceState, setVoiceState] = useState(voice.snapshot());
  const talkingRef = useRef<Briefing | null>(null);
  const ownerCheck = useRef(isCurrentOwner); ownerCheck.current = isCurrentOwner;
  const aiRef = useRef(false), aiId = useRef<string | undefined>(undefined);
  const [aiEnabled, setAiEnabled] = useState(false);
  const actionRef = useRef(false);
  const memoryRef = useRef(false), systemSpeech = useRef(false);
  const [memoryEnabled, setMemoryEnabled] = useState(false);
  const [actionMode, setActionMode] = useState(false);
  const resumeAfterReview = useRef(false);
  const [proposal, setProposal] = useState<Approval | null>(null);
  const [answer, setAnswer] = useState('');
  const sendRef = useRef<(text: string) => Promise<string | null>>(async () => null);
  const foreground = () => focused.current && ownerCheck.current() && AppState.currentState === 'active';
  const receipt=useRef<{item:Briefing;reply:string;indices:number[];stamp:number}|undefined>(undefined);
  const timing=useRef(new LocalTiming());
  const pendingDraftReference=useRef<ChatInput['briefingReference']>(undefined);
  const recordPresentation=(item:Briefing,reply:string,indices:number[])=>{
    if(item.incrementalReview&&indices.length&&!(('email') in querySources.current))
      receipt.current={item,reply,indices,stamp:generation.current};
  };
  const completePresentation=(reply:string,outcome:import('./voice').VoiceOutcome)=>{
    const pending=receipt.current;receipt.current=undefined;
    if(!pending||pending.reply!==reply||outcome.cancelled||outcome.error||outcome.truncated||!foreground()||
      pending.stamp!==generation.current||!talkingRef.current||
      snapshotKey(pending.item).day!==snapshotKey(talkingRef.current).day||snapshotKey(pending.item).slot!==snapshotKey(talkingRef.current).slot)return;
    void api.acknowledgeGmailHighlights(snapshotKey(pending.item),pending.indices).catch(()=>{/* leave pending */});
  };
  // Reuse the bounded, serial conversation loop, but scope both capture and
  // playback to the briefing modal. Ending it cannot cancel another feature.
  const [conversation] = useState(() => new VoiceConversation({
    voice: {
      snapshot: () => voice.snapshot(),
      dictate: (commit, purpose, complete, requestPermission) => voice.dictate(commit, purpose === 'conversation-network' ? 'briefing-network' : 'briefing', complete, requestPermission),
      speak: (text, _purpose, complete) => voice.speak(text, 'briefing', complete),
      cancelConversation: () => voice.cancelBriefing()
    },
    foreground, ready: () => !!talkingRef.current,
    send: text => sendRef.current(text), replyComplete:completePresentation
  }));
  const [conversationState, setConversationState] = useState(conversation.snapshot());
  const times = settings.times ?? [settings.time];
  const validTimes = times.length >= 1 && times.length <= 6 && new Set(times).size === times.length && times.every(t => /^([01]\d|2[0-3]):[0-5]\d$/.test(t));
  const stopVoice = () => {
    generation.current++; receipt.current=undefined; resetQueries();selected.current=undefined; selectionHistory.current={}; pendingTurn.current=undefined; clearTimeout(alarmPoll.current);
    if (alarm) alarmConsumed.current = alarm.id;
    if (invite) consumedInvite.current = invite;
    talkingRef.current = null; aiRef.current = false; aiId.current = undefined; actionRef.current = false; memoryRef.current = false; setMemoryEnabled(false); setActionMode(false); setProposal(null); resumeAfterReview.current = false;
    if (conversation.snapshot().phase !== 'inactive') conversation.end();
    else void voice.cancelBriefing();
    setWaitingAlarm(false); setInvitation(null); setTalking(null); setQuestion(''); setAiEnabled(false); setAnswer('');
  };
  const pendingAlarm = () => !!alarm && alarm.id !== alarmConsumed.current && Date.now() >= alarm.at && Date.now() - alarm.at < 300000;
  const retryAlarm = (stamp: number) => {
    if (!foreground() || stamp !== generation.current || !pendingAlarm()) return false;
    setWaitingAlarm(true); clearTimeout(alarmPoll.current);
    alarmPoll.current = setTimeout(() => {
      if (foreground() && stamp === generation.current) {
        if (lock.current) { if (!retryAlarm(stamp)) { setWaitingAlarm(false); setError('The scheduled briefing is not ready. Refresh history to listen when available.'); } }
        else void action(refresh);
      }
    }, 5000);
    return true;
  };
  const refresh = async () => {
    const stamp = generation.current;
    const ticket = briefingAlarm.readTicket();
    const [config, history, calls] = await Promise.all([api.briefingSettings(), api.listBriefings(),localCallsEnabled(owner,preferenceOrigin())]);
    if (!foreground() || stamp !== generation.current) return;
    const { available, nextRunAt, ...values } = config;
    setSaved(values); setLocalCalls(calls);
    try { setAlarmStatus(await briefingAlarm.sync(owner, values, false, ticket)); } catch { setAlarmStatus(await briefingAlarm.status(owner).catch(() => noAlarm)); }
    if (!foreground() || stamp !== generation.current) return;
    setAvailable(available); setNextRun(nextRunAt); setSavedTimezone(values.timezone); setSettings(!values.enabled && values.timezone === 'UTC' ? { ...values, timezone: deviceTimezone() } : values); setItems(history.items); setLoaded(true);
    if (alarm && alarm.id !== alarmConsumed.current && focused.current && stamp === generation.current && AppState.currentState === 'active') {
      const matching = matchAlarmBriefing(alarm, values, history.items);
      if (matching) {
        alarmConsumed.current = alarm.id; clearTimeout(alarmPoll.current); setWaitingAlarm(false);
        // Native Answer explicitly authorized this foreground briefing; still require an idle voice engine.
        if (voice.snapshot().phase === 'idle') void startVoice(matching, true, !!values.includeReminders);
        else setInvitation(matching);
      } else if (values.enabled && retryAlarm(stamp)) {
        // Wait only for this occurrence, never play previous history.
      } else { alarmConsumed.current = alarm.id; setWaitingAlarm(false); setError('The scheduled briefing is not ready. Refresh history to listen when available.'); }
    } else if (invite && invite !== consumedInvite.current && focused.current && stamp === generation.current && AppState.currentState === 'active') {
      consumedInvite.current = invite;
      const latest = history.items[0];
      if (values.enabled && values.push && values.voiceCall && latest && Math.abs(Date.now() - Date.parse(latest.generatedAt)) < 300000) setInvitation(latest);
    }
  };
  const action = async (work: () => Promise<void>) => {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError('');
    const stamp = generation.current;
    try { await work(); } catch (e) {
      if (work !== refresh || !retryAlarm(stamp)) setWaitingAlarm(false);
      setError(e instanceof Error ? e.message : 'Unable to load briefing.');
    }
    finally { lock.current = false; setBusy(false); }
  };
  useFocusEffect(useCallback(() => {
    focused.current = true; generation.current++;
    const unsubscribe = voice.subscribe(setVoiceState);
    const offConversation = conversation.subscribe(setConversationState);
    const state = AppState.addEventListener('change', next => {
      if (next === 'active') void briefingAlarm.status(owner).then(value => { if (foreground()) setAlarmStatus(value); }).catch(() => undefined);
      if (next === 'background' || (next !== 'active' && voice.snapshot().phase !== 'permission')) stopVoice();
    });
    const load = () => {
      if (!focused.current) return;
      if (lock.current) { alarmPoll.current = setTimeout(load, 200); return; }
      void action(refresh);
    };
    load();
    return () => { focused.current = false; unsubscribe(); offConversation(); state.remove(); stopVoice(); };
  }, [api, owner, invite, alarm?.id]));
  const startVoice = async (item: Briefing, interactive = false, includeReminders = !!saved?.includeReminders) => {
    if (!foreground() || collecting.current || voice.snapshot().phase !== 'idle' || conversation.snapshot().phase !== 'inactive') return;
    if (talkingRef.current !== item) {
      const stamp=generation.current;
      collecting.current=true;
      try {
        const access=await api.briefingAccess(snapshotKey(item));
        if(!foreground()||stamp!==generation.current)return;
        const local=await collectLocalBriefing(owner,preferenceOrigin(),includeReminders&&access.reminders,()=>foreground()&&stamp===generation.current);
        if(!foreground()||stamp!==generation.current||voice.snapshot().phase!=='idle')return;
        item=authorizedSnapshot({...item,local},access,true); resetQueries();selected.current=undefined;selectionHistory.current={};
      } catch {
        if(foreground()&&stamp===generation.current)setError('Unable to confirm briefing authorization. Refresh history before listening.');
        return;
      } finally {collecting.current=false;}
    }
    if (talkingRef.current !== item) { pendingTurn.current=undefined; aiRef.current = false; aiId.current = undefined; actionRef.current = false; memoryRef.current = false; setMemoryEnabled(false); setActionMode(false); setProposal(null); resumeAfterReview.current = false; setAiEnabled(false); setAnswer(''); }
    talkingRef.current = item;
    setInvitation(null); setTalking(item); setQuestion('');
    const stamp=generation.current;
    const acknowledge=(outcome:import('./voice').VoiceOutcome)=>{
      if(!foreground()||stamp!==generation.current||talkingRef.current!==item)return;
      const indices=spokenGmailIndices(item,outcome);
      if(indices.length)void api.acknowledgeGmailHighlights(snapshotKey(item),indices).catch(()=>{ /* keep pending if receipt is unavailable */ });
    };
    if (interactive) { systemSpeech.current = false; conversation.start(false, briefingNarration(item),acknowledge); }
    else void voice.speak(briefingNarration(item), 'briefing',acknowledge);
  };
  const askVoice = () => { if (talkingRef.current && foreground()) { systemSpeech.current = false; conversation.start(); } };
  const askWithSystemSpeech = () => {
    const item = talkingRef.current;
    const stamp = generation.current;
    if (!item || !foreground() || conversation.snapshot().phase !== 'inactive') return;
    Alert.alert('Use system speech for this briefing?', 'Your Android speech provider may process microphone audio online. Buddy uses only your final questions in this open briefing. This does not authorize AI follow-ups, actions or background listening.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Continue', onPress: () => {
        if (foreground() && talkingRef.current === item && stamp === generation.current) {
          systemSpeech.current = true; conversation.start(true);
        }
      } }
    ]);
  };
  const followup = async (text: string, voiced: boolean): Promise<string | null> => {
    receipt.current=undefined;
    const sessionItem = talkingRef.current;
    if (!sessionItem || !foreground() || (voiced && conversation.snapshot().phase !== 'processing') || proposal) return null;
    if(isBriefingStop(text)){stopVoice();return null;}
    let item=sessionItem;
    const stamp = generation.current;
    const actionModeForTurn = actionRef.current, aiForTurn = aiRef.current, memoryForTurn = memoryRef.current;
    const actionVersion=api.consentVersion('actions'),memoryVersion=api.consentVersion('memory');
    const current = () => foreground() && stamp === generation.current && talkingRef.current === sessionItem &&
      actionRef.current === actionModeForTurn && aiRef.current === aiForTurn && memoryRef.current === memoryForTurn && (!actionModeForTurn||api.consentVersion('actions')===actionVersion) && (!memoryForTurn||api.consentVersion('memory')===memoryVersion) && (!voiced || conversation.snapshot().phase === 'processing');
    // Existing local snapshot is not an ongoing grant. Revalidate the saved
    // source and the native call permission without sending private content.
    try {
      const [access,callsAllowed]=await Promise.all([api.briefingAccess(snapshotKey(item)),
        item.local?.calls.status==='available'?Promise.all([localCallsEnabled(owner,preferenceOrigin()),missedCallDevice.granted()]).then(v=>v.every(Boolean)).catch(()=>false):Promise.resolve(true)]);
      if(!current())return null;
      item=authorizedSnapshot(item,access,callsAllowed);
      // A fresh query has its own authorization proof; defer its selection check
      // until the fresh result is revalidated below, even if the old snapshot is stale.
      const permitted=(kind:BriefingSelection['kind'])=>kind==='email'?('email' in querySources.current||access.gmail):kind==='event'?('event' in querySources.current||access.calendar):kind==='call'?callsAllowed:access.reminders;
      if(selected.current&&!permitted(selected.current.kind))selected.current=undefined;
      for(const kind of Object.keys(selectionHistory.current) as BriefingSelection['kind'][])if(!permitted(kind))delete selectionHistory.current[kind];
      // Never fall back to a saved snapshot when a newer search expired,
      // failed, was revoked, or was made under a different conversation.
      for(const kind of ['email','event'] as const){
        if(!(kind in querySources.current))continue;
        const runId=querySources.current[kind],conversationId=aiId.current;
        const result=runId&&conversationId&&aiForTurn?await api.freshQueryResult(conversationId,runId).catch(()=>null):null;
        if(!current())return null;
        item=applyQueryResult(item,kind,result?.kind===kind?result:null);
        if(!result||result.kind!==kind){querySources.current[kind]=null;if(selected.current?.kind===kind)selected.current=undefined;delete selectionHistory.current[kind];}
      }
      setTalking(item);
    }catch{
      if(current()){stopVoice();setError('Briefing authorization could not be confirmed. Refresh before continuing.');}
      return null;
    }
    const chosen=selected.current;
    let timingCommand=false;
    if(chosen?.kind==='alarm'||chosen?.kind==='reminder'){
      const row=chosen.kind==='alarm'?item.local?.alarms[chosen.index]:item.reminders?.[chosen.index];
      const command=await timing.current.prepare(text,row?{kind:chosen.kind,id:row.id,at:typeof row.at==='number'?row.at:Date.parse(row.at),label:'label' in row?row.label:'Buddy reminder'}:undefined,{
        enabled:actionModeForTurn,version:actionVersion,review:reviewTiming,
        current:()=>current()&&selected.current===chosen&&api.consentSettled('actions'),
        valid:async source=>{
          if(!(await api.briefingAccess(snapshotKey(item))).reminders)return false;
          if(source.kind==='alarm'){
            const status=await eventAlarm.status(owner);
            return status.supported&&status.items.some(a=>a.scheduled!==false&&!a.ringing&&a.at===source.at&&a.id===source.id&&(a.label??'Calendar alarm')===source.label);
          }
          return (await api.backgroundHistory()).items.some(r=>r.id===source.id&&r.kind==='reminder'&&(r.status==='queued'||r.status==='running')&&Date.parse(r.scheduledAt)===source.at);
        }
      });
      if(!current())return null;
      if(command){
        if('text' in command){setAnswer(command.text);setQuestion('');return command.text;}
        timingCommand=true;text=command.command;
      }
    }else timing.current.reset();
    const originalText=text;
    const queryKind=aiForTurn&&!timingCommand?queryIntent(text,ordinalFocus.current===latestQuery.current?latestQuery.current:undefined):undefined;
    const retryPage=pendingTurn.current?.page;
    const pageRunId=queryKind&&isQueryPage(text)?querySources.current[queryKind]??(retryPage?.kind===queryKind&&retryPage.text===text?retryPage.runId:undefined):undefined;
    const savedRetry=pendingTurn.current?.saved;
    const savedGmailPage=queryKind==='email'&&isQueryPage(text)&&!pageRunId?(savedRetry?.text===text&&savedRetry.snapshot.day===sessionItem.localDate&&savedRetry.snapshot.slot===(sessionItem.slot??'legacy')?savedRetry.snapshot:!('email' in querySources.current)&&item.gmailDigest&&!item.incrementalReview?snapshotKey(item):undefined):undefined;
    if(queryKind&&isQueryPage(text)&&!pageRunId&&!savedGmailPage)return 'Run a fresh query for that source before requesting another page.';
    // A failed/lost new query cannot silently reactivate an older result.
    const invalidateQuery=(kind:QueryKind,runId:string|null)=>{
      pendingDraftReference.current=undefined;querySources.current[kind]=runId;latestQuery.current=kind;ordinalFocus.current=kind;selected.current=undefined;delete selectionHistory.current[kind];
    };
    const freshReference=(kind:'email'|'event',index:number):ChatInput['briefingReference']|undefined=>{
      if(!(kind in querySources.current))return {day:item.localDate,slot:item.slot??'legacy',index,kind};
      const runId=querySources.current[kind];return runId?{queryRunId:runId,index,kind}:undefined;
    };
    const acceptQuery=async(query:{kind:QueryKind;runId:string})=>{
      invalidateQuery(query.kind,query.runId);
      const view=aiId.current?await api.freshQueryResult(aiId.current,query.runId).catch(()=>null):null;
      if(!current())return false;
      if(!view||view.kind!==query.kind){invalidateQuery(query.kind,null);setTalking(applyQueryResult(item,query.kind,null));return false;}
      setTalking(applyQueryResult(item,query.kind,view));return true;
    };
    const replyLocal=async(local:{text:string;selection?:BriefingSelection;focus?:BriefingSelection['kind']})=>{
      pendingDraftReference.current=undefined;
      if(local.selection)select(local.selection);else{selected.current=undefined;ordinalFocus.current=local.focus;}
      let response=local.text;
      // A direct request to read a selected email may retrieve the bounded
      // original body locally, never in general chat or semantic model context.
      if(local.selection?.kind==='email'&&/\bread\b/i.test(originalText)&&!/\bagain\b/i.test(originalText)){
        try{
          const queryRun=querySources.current.email;
          const mail='email' in querySources.current?
            await api.readFreshQueryEmail(aiId.current!,queryRun!,local.selection.index):
            await api.readBriefingEmail(snapshotKey(item),local.selection.index);
          if(!current())return null;
          const clean=(v:string)=>v.replace(/[\p{Cc}\p{Cf}]/gu,' ').trim();
          response=clean(mail.subject)+'. '+clean(mail.text);
          if(mail.excerptOnly||response.length>3750)response=response.slice(0,3750)+'… This is a bounded excerpt; open Gmail for the complete message.';
        }catch{
          if(!current())return null;
          try{const access=await api.briefingAccess(snapshotKey(item));if(!current())return null;if(!access.gmail)return 'Gmail authorization changed. No email read.';}
          catch{return 'Unable to confirm Gmail authorization. No email read.';}
          if('email' in querySources.current)return 'The fresh email body is unavailable or authorization changed. Repeat the query or open Gmail.';
          response+=' Original body unavailable; open Gmail for the original.';
        }
      }
      if(local.selection?.kind==='call'&&(!await missedCallDevice.granted().catch(()=>false)||!await localCallsEnabled(owner,preferenceOrigin())))return 'Missed-call access is no longer authorized.';
      if(!current())return null;
      if(local.selection?.kind==='email'&&item.gmailDigest?.highlights[local.selection.index]&&item.gmailDigest.highlights[local.selection.index]?.category!=='security')recordPresentation(item,response,[local.selection.index]);
      setAnswer(response);setQuestion('');return response;
    };
    const ordinal=latestOrdinal(text,ordinalFocus.current);
    if(bareOrdinalIndex(text)!==undefined&&!ordinal)return 'Which source do you mean? Say the item number and source, for example second email or second Calendar event.';
    const local = queryKind?null:ordinal?readSelection(item,ordinal):contextualRead(item,text,Date.now(),selected.current);
    if(local)return replyLocal(local);
    // Keep the existing deterministic grammar fast. For unmatched personal
    // references, one consented semantic classification selects only a typed
    // local target; generated command text is fixed grammar, not model prose.
    const direct=/^(?:call (?:that|this) (?:person|caller) back|call (?:them|him|her) back|return (?:that|this) call|what other unread emails do i have|(?:read|show|summari[sz]e) (?:the )?(?:next|more|other) unread emails|remind me \d{1,5} (?:minutes?|mins?) before (?:that|this|the) (?:meeting|event|appointment|interview|assessment)|(?:schedule|add|create|book) (?:that|this|the) (?:interview|assessment)(?: (?:in|on) my calendar)?)[?.!]?$/i;
    const slotReply=emailSlot(text);
    if(!timingCommand&&aiForTurn&&!queryKind&&!slotReply&&!contextualActionIntent(text)&&!direct.test(text.trim())&&!briefingTopic(text)&&text.trim().length<=350){
      const email=querySources.current.email??undefined,event=querySources.current.event??undefined;
      const queryContext=aiId.current&&(email||event)?{conversationId:aiId.current,email,event}:undefined;
      const input=semanticContext(item,text.trim(),selected.current,selectionHistory.current,queryContext);
      const likelyReference=input.sources.some(source=>source.matches.length>0)||
        /\b(?:email|emails|interview|assessment|appointment|meeting|event|calendar|caller|call|reminder|alarm|deadline|conflict|priority|priorities|it|that|this|them|him|her|first|second|third|previous)\b/i.test(text);
      if(likelyReference){
        try{
          const meaning=await api.resolveBriefing(input);
          if(!current())return null;
          if(('target' in meaning&&meaning.target.kind==='call'||meaning.intent==='list'&&meaning.kind==='call')&&
            (!await localCallsEnabled(owner,preferenceOrigin())||!await missedCallDevice.granted().catch(()=>false)))return 'Missed-call access is no longer authorized.';
          if(!current())return null;
          const resolved=resolveBriefingMeaning(item,input,meaning);
          if(resolved.kind==='reply')return replyLocal(resolved);
          if(resolved.kind==='command'){
            if(resolved.selection)select(resolved.selection);
            text=resolved.text;
            const resolvedLocal=contextualRead(item,text,Date.now(),selected.current);
            if(resolvedLocal)return replyLocal(resolvedLocal);
          }
        }catch{
          if(!current())return null;
          return 'Unable to resolve that reference safely. Say the source and item number, or try again.';
        }
      }
    }
    if(/^(?:call (?:that|this) (?:person|caller) back|call (?:them|him|her) back|return (?:that|this) call)[?.!]?$/i.test(text.trim())){
      const choice=selected.current;
      const group=choice?.kind==='call'?item.local?.calls.groups[choice.index]:undefined;
      if(!group?.number)return 'Select a missed caller with an available number first. No call placed.';
      if(!actionModeForTurn)return 'Enable briefing action proposals before requesting a callback. No call placed.';
      const number=group.number;
      let confirmed=false;
      const stillCurrent=()=>foreground()&&stamp===generation.current&&talkingRef.current===sessionItem&&actionRef.current;
      if(voiced)conversation.end('Review the callback confirmation.');
      Alert.alert('Open Phone for callback?',group.name+' · '+number+'\nPhone will ask you to place the call.',[
        {text:'Cancel',style:'cancel'},
        {text:'Open Phone',onPress:()=>void (async()=>{
          if(confirmed||!stillCurrent()||!await localCallsEnabled(owner,preferenceOrigin())||!await missedCallDevice.granted()||!stillCurrent()||confirmed)return;
          confirmed=true;
          try {await telephony.openDialer(number);}catch{if(stillCurrent())setError('Callback unavailable. No call placed.');}
        })()}
      ]);
      return voiced?null:'Review the callback confirmation. No call placed.';
    }
    if(!queryKind&&/^(?:what other unread emails do i have|(?:read|show|summari[sz]e) (?:the )?(?:next|more|other) unread emails)[?.!]?$/i.test(text.trim())){
      if(!item.incrementalReview)return 'Enable incremental unread briefing mode and generate a fresh briefing for another batch.';
      try {
        const key=JSON.stringify([stamp,'next-unread',item.localDate,item.slot]);
        const id=pendingTurn.current?.key===key?pendingTurn.current.id:Crypto.randomUUID();pendingTurn.current={key,id};
        const next=await api.generateBriefing(id);
        if(!current())return null;
        const fresh:Briefing={...next,local:item.local};
        talkingRef.current=fresh;setTalking(fresh);resetQueries();selected.current=undefined;selectionHistory.current={};pendingTurn.current=undefined;
        const response=briefingNarration(fresh,'gmail')+' '+(fresh.incrementalReview?fresh.incrementalReview.newReviewed+' newly reviewed, '+fresh.incrementalReview.previouslyReviewed+' previously scanned in this batch.':'');
        recordPresentation(fresh,response,spokenGmailIndices(fresh,{cancelled:false,error:''}));return response;
      }catch{return current()?'The next unread batch was unavailable. Try again later.':null;}
    }
    let reference: ChatInput['briefingReference']=slotReply&&actionModeForTurn?pendingDraftReference.current:undefined;
    if(!slotReply||!actionModeForTurn)pendingDraftReference.current=undefined;
    const contextualAction=contextualActionIntent(text);
    if(contextualAction?.mode==='reminder'&&selected.current?.kind==='event'&&contextualAction.kind!=='assessment'){
      if(!actionModeForTurn)return 'Enable action proposals to request a Calendar event reminder.';
      reference=freshReference('event',selected.current.index);if(!reference)return 'Repeat the Calendar query first. Nothing was scheduled.';
    }
    if(!reference&&contextualAction&&(!contextualAction.kind||/^(?:interview|assessment)$/.test(contextualAction.kind))){
      if(!actionModeForTurn)return 'Enable action proposals to request an interview action.';
      const kind=contextualAction.kind;
      const matches=item.gmailDigest?.highlights.map((h,index)=>({h,index})).filter(({h})=>h.actions?.some(a=>kind?a.kind===kind:/^(?:interview|assessment)$/.test(a.kind)))??[];
      const choice=selected.current?.kind==='email'?matches.find(m=>m.index===selected.current?.index):kind&&matches.length===1?matches[0]:undefined;
      if(!choice)return 'Select the exact interview or assessment email first.';
      reference=freshReference('email',choice.index);if(!reference)return 'Repeat the email query first. Nothing was scheduled.';
    }
    if(!reference&&contextualAction)return 'Select the exact Calendar event or email first. Nothing was scheduled.';
    // A lost response must not create a second action. Retry the same UUID
    // only within the same explicit session, utterance, selection and consent.
    const retryKey=JSON.stringify([stamp,text,reference??null,pageRunId??savedGmailPage??null,actionModeForTurn,aiForTurn,memoryForTurn,deviceTimezone()]);
    const recovering=pendingTurn.current?.key===retryKey;
    const requestId=recovering?pendingTurn.current!.id:Crypto.randomUUID();
    if(queryKind){invalidateQuery(queryKind,null);setTalking(applyQueryResult(item,queryKind,null));}
    const reply = await briefingFollowup(item, text, aiForTurn&&!timingCommand, {
      current, conversationId: () => aiId.current,
      create: () => api.createConversation('Briefing follow-up'),
      remember: id => { aiId.current = id; }, chat: input => api.chat(input),
      requestId: () => {pendingTurn.current={key:retryKey,id:requestId,...(queryKind&&pageRunId?{page:{kind:queryKind,text,runId:pageRunId}}:{}),...(savedGmailPage?{saved:{text,snapshot:savedGmailPage}}:{})};return requestId;}, timezone: deviceTimezone,recovering
    }, actionModeForTurn, memoryForTurn,reference,!!queryKind,pageRunId,savedGmailPage);
    if (!current() || reply.kind === 'stale') return null;
    if(reply.kind!=='unavailable'){pendingTurn.current=undefined;pendingDraftReference.current=('emailDraftPending' in reply&&reply.emailDraftPending)?reference:undefined;}
    if (reply.kind === 'stop') { stopVoice(); return null; }
    if (reply.kind === 'local') {
      const detail=briefingEmailPresentation(item,text);
      if(detail?.text===reply.text)recordPresentation(item,reply.text,detail.indices);
      else if(briefingTopic(text)==='all'||briefingTopic(text)==='gmail')recordPresentation(item,reply.text,spokenGmailIndices(item,{cancelled:false,error:''}));
      selected.current=undefined;ordinalFocus.current=undefined;setQuestion(''); return reply.text;
    }
    if (reply.kind === 'ai') {
      if(reply.query&&(!await acceptQuery(reply.query)||!current()))return current()?'The query could not be authorized as a selectable result. Repeat it before reading details.':null;
      setAnswer(reply.text); setQuestion(''); return reply.text;
    }
    if (reply.kind === 'action') {
      if(reply.query){if(!await acceptQuery(reply.query)||!current())return current()?'The query result could not be authorized. Repeat it before reading details.':null;setAnswer(reply.text);setQuestion('');return reply.text;}
      setAnswer(reply.text); setQuestion('');
      try {
        const rows = await api.listApprovals();
        if (!current()) return null;
        const exact = rows.items.filter(p => p.runId === reply.runId && p.status === 'pending' &&
          p.kind === p.payload?.kind && (p.payload.kind === 'calendar_create' || isDeviceReminder(p.payload)));
        if (exact.length === 1) {
          setProposal(exact[0]!); resumeAfterReview.current = voiced;
          if (voiced) conversation.end('Review and approve the exact proposal below.');
          return null;
        }
        if (exact.length > 1) {
          if (voiced) conversation.end('Review the proposals in Approvals.');
          setAnswer('Multiple proposals returned. Review them in Approvals. No action was executed.');
          return null;
        }
      } catch {
        if (current()) {
          if (voiced) conversation.end('Check Approvals before retrying.');
          setAnswer('Unable to verify the proposal. Open Approvals before retrying. No action was executed by this briefing.');
        }
        return null;
      }
      return reply.text;
    }
    if (reply.kind === 'draft') {
      setQuestion(reply.text);
      if (voiced) conversation.end('Review this question in chat, or enable optional AI follow-ups.');
    } else {
      const message='The response could not be confirmed. Repeat the same question to safely retry, or check Approvals before requesting a different action.';
      setAnswer(message);
      if(voiced)return message;
    }
    return null;
  };
  sendRef.current = text => followup(text, true);
  const enableActions = () => {
    const stamp = generation.current, item = talkingRef.current;
    Alert.alert('Enable briefing action proposals?', 'In this open briefing, spoken or typed action requests can propose Calendar events or local Buddy alarms. The briefing itself is not attached to AI requests. General AI questions require separate consent. Every action must be reviewed and approved by you on this screen. If you were talking, listening resumes after the decision. Say “end briefing” to stop.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Enable', onPress: () => {
        if (foreground() && stamp === generation.current && item === talkingRef.current && conversation.snapshot().phase === 'inactive') {
          actionRef.current = true; setActionMode(true);
        }
      }}
    ]);
  };
  const decideProposal = (decision: 'approve' | 'reject', calendarAlarm = false) => {
    const item = proposal, stamp = generation.current, briefing = talkingRef.current;
    if (!item?.payload || !foreground() || (decision==='approve'&&!actionRef.current)) return;
    const current = approvalAuthority(api,()=>foreground() && stamp === generation.current && talkingRef.current === briefing && (decision==='reject'||actionRef.current),decision);
    const detail = approvalAlarmDetail(item.payload) + (calendarAlarm ? '\nAlso register a ringing Buddy alarm on this device.' : '');
    Alert.alert(decision === 'approve' ? 'Approve this exact action?' : 'Reject this proposal?', detail, [
      { text: 'Cancel', style: 'cancel' },
      { text: decision === 'approve' ? 'Approve' : 'Reject', onPress: () => void action(async () => {
        if (!current()) return;
        const outcome = await decideWithAlarm(api, owner, item, decision, calendarAlarm, current);
        if (!current()) return;
        setProposal(null); setAnswer(outcome.notice);
        const resume = resumeAfterReview.current; resumeAfterReview.current = false;
        if (voice.snapshot().phase === 'idle') {
          if (resume) conversation.start(systemSpeech.current, outcome.notice);
          else void voice.speak(outcome.notice, 'briefing');
        }
      }) }
    ]);
  };
  const enableAI = () => {
    const stamp = generation.current, item = talkingRef.current;
    Alert.alert('Enable AI follow-ups for this briefing?', 'Other spoken questions will be sent as chat messages to your configured AI provider. Only source types, counts and locally matching item positions may accompany a reference question; no email bodies, caller details or event titles are attached. Saved memory is off unless separately enabled. Calendar and alarm proposals require separate consent and exact review; no other AI actions are allowed. You can pause or end the session at any time. Sent requests may finish after you stop.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Enable', onPress: () => {
        if (foreground() && stamp === generation.current && item === talkingRef.current && conversation.snapshot().phase === 'inactive') {
          aiRef.current = true; setAiEnabled(true);
        }
      }}
    ]);
  };
  const reviewChat = (draft: string) => {
    const id = aiId.current;
    stopVoice();
    const stamp = generation.current;
    void action(() => openChat(draft, id, () => foreground() && stamp === generation.current));
  };
  const save = () => {
    const persist = () => void action(async () => {
      if (!foreground()) return;
      const finish = briefingAlarm.beginUpdate();
      try {
        const updated = await api.configureBriefing({ ...settings, time: [...times].sort()[0]!, times: [...times].sort(), voiceCall: !!settings.voiceCall && settings.push }, settings.enabled, settings.enabled && !!settings.includeGmailDigest, settings.enabled && !!settings.includeExtendedGmailDigest);
        // Disable immediately after a successful server update even if refresh/history fails.
        if (!updated.enabled) await briefingAlarm.clear(owner);
        finish();
        if (updated.enabled && ownerCheck.current()) {
          const ticket = briefingAlarm.readTicket();
          setAlarmStatus(await briefingAlarm.sync(owner, updated, false, ticket));
        }
      } finally { finish(); }
      await refresh();
    });
    if (!settings.enabled) return persist();
    Alert.alert('Enable daily briefing?', 'Buddy will read and store selected sources at ' + [...times].sort().join(', ') + ' (' + settings.timezone + ') each day: ' + [settings.includeGmail ? (settings.includeGmailDigest ? 'a local digest of up to ' + (settings.incrementalGmailBatch ?? (settings.includeExtendedGmailDigest ? '250' : '25')) + (settings.incrementalGmailBatch?' oldest unread inbox messages':' inbox messages') + ' (subjects and short snippets, with up to ten highlights)' : 'up to five Gmail headers') : '', settings.includeCalendar ? 'up to '+(settings.includeExtendedCalendar?50:10)+' upcoming Calendar event titles and times' : '', settings.includeReminders ? 'pending Buddy reminder times and local device alarms' : '', settings.includeJobs ? 'up to five newly saved jobs from your discovery history' : ''].filter(Boolean).join(' and ') + '. Briefing snapshots are retained for 30 days. Incremental processed IDs are retained until disabled, history cleared or Gmail disconnected. No full email bodies, event descriptions or AI provider disclosure. Local digest categories and action cues are keyword estimates. Optional notifications contain no private details. A voice invitation never reads private data aloud until you answer.', [
      { text: 'Cancel', style: 'cancel' }, { text: 'Authorize', onPress: persist }
    ]);
  };
  const erase = () => Alert.alert('Delete briefing history?', 'This also disables future briefings.', [
    { text: 'Cancel', style: 'cancel' }, { text: 'Delete', style: 'destructive', onPress: () => void action(async () => { if (!foreground()) return; stopVoice(); const finish = briefingAlarm.beginUpdate(); try { await briefingAlarm.clear(owner); await api.clearBriefings(); } finally { finish(); } await refresh(); }) }
  ]);
  return <ScrollView contentContainerStyle={styles.content}>
    <Text style={styles.heading}>Daily briefing</Text>
    <Text>Choose Gmail headers or an optional private inbox digest from the previous 24 hours, Calendar events in the next 24 hours, and recently saved job matches.</Text>
    {!available && <Text>Background jobs are unavailable.</Text>}
    <View style={styles.row}><Text>Enable briefing</Text><Switch accessibilityLabel="Enable daily briefing" value={settings.enabled} disabled={busy || (!available && !settings.enabled)} onValueChange={enabled => setSettings(s => ({ ...s, enabled }))} /></View>
    <View style={styles.row}><Text>Include Gmail</Text><Switch accessibilityLabel="Include Gmail" value={settings.includeGmail} disabled={busy} onValueChange={includeGmail => setSettings(s => ({ ...s, includeGmail, includeGmailDigest: includeGmail && !!s.includeGmailDigest, includeExtendedGmailDigest: includeGmail && !!s.includeExtendedGmailDigest, incrementalGmailBatch:includeGmail?s.incrementalGmailBatch:null }))} /></View>
    {settings.includeGmail && <>
      <View style={styles.row}><Text>Intelligent Gmail digest (local)</Text><Switch accessibilityLabel="Include local Gmail digest" value={!!settings.includeGmailDigest} disabled={busy} onValueChange={includeGmailDigest => setSettings(s => ({ ...s, includeGmailDigest, includeExtendedGmailDigest: includeGmailDigest && !!s.includeExtendedGmailDigest, incrementalGmailBatch:includeGmailDigest?s.incrementalGmailBatch:null }))} /></View>
      {settings.includeGmailDigest && <>
        <View style={styles.row}><Text>Expanded inbox coverage</Text><Switch accessibilityLabel="Review up to 250 messages" value={!!settings.includeExtendedGmailDigest} disabled={busy} onValueChange={includeExtendedGmailDigest => setSettings(s => ({ ...s, includeExtendedGmailDigest,incrementalGmailBatch:includeExtendedGmailDigest?null:s.incrementalGmailBatch }))} /></View>
        <View style={styles.row}><Text>Incremental unread digest</Text><Switch accessibilityLabel="Incremental unread digest" value={!!settings.incrementalGmailBatch} disabled={busy} onValueChange={enabled=>setSettings(s=>({...s,incrementalGmailBatch:enabled?10:null,includeExtendedGmailDigest:enabled?false:s.includeExtendedGmailDigest}))}/></View>
        {!!settings.incrementalGmailBatch&&<View style={styles.row}><Text>Batch size</Text>{[5,10,15,25].map(n=><Button key={n} title={String(n)} disabled={busy||settings.incrementalGmailBatch===n} onPress={()=>setSettings(s=>({...s,incrementalGmailBatch:n}))}/>)}</View>}
        {!!settings.incrementalGmailBatch?<Text>Review oldest unread messages across the inbox in bounded batches. Save account-bound processed IDs until disabled or history cleared; never mark as read.</Text>:<Text>Reviews up to {settings.includeExtendedGmailDigest ? 250 : 25} inbox messages, including read and unread mail. Saves category counts and up to ten short highlights without sharing email data with an AI provider. Larger inboxes or timeouts may produce a partial digest.</Text>}
      </>}
    </>}
    <View style={styles.row}><Text>Include Calendar</Text><Switch accessibilityLabel="Include Calendar" value={settings.includeCalendar} disabled={busy} onValueChange={includeCalendar => setSettings(s => ({ ...s, includeCalendar,includeExtendedCalendar:includeCalendar&&s.includeExtendedCalendar }))} /></View>
    {settings.includeCalendar&&<View style={styles.row}><Text>Include up to 50 upcoming events</Text><Switch accessibilityLabel="Expand Calendar briefing coverage" value={!!settings.includeExtendedCalendar} disabled={busy} onValueChange={includeExtendedCalendar=>setSettings(s=>({...s,includeExtendedCalendar}))}/></View>}
    <View style={styles.row}><Text>Include pending reminders and device alarms</Text><Switch accessibilityLabel="Include reminders and alarms" value={!!settings.includeReminders} disabled={busy} onValueChange={includeReminders=>setSettings(s=>({...s,includeReminders}))}/></View>
    <View style={styles.row}><Text>Include local missed calls</Text><Switch accessibilityLabel="Include local missed calls" value={localCalls} disabled={busy} onValueChange={enabled=>{
      if(!enabled){void action(async()=>{await configureLocalCalls(owner,preferenceOrigin(),false,foreground);setLocalCalls(false);stopVoice();});return;}
      Alert.alert('Include device missed calls?','Read missed calls from the past 24 hours only on this unlocked phone. Names and numbers stay local. Available only in the explicitly opted-in controlled candidate with eligible Android Assistant or Phone role and call-log permission.',[{text:'Cancel',style:'cancel'},{text:'Authorize',onPress:()=>void action(async()=>{
        const allowed=await configureLocalCalls(owner,preferenceOrigin(),true,foreground);if(!foreground())return;setLocalCalls(allowed);
        if(!allowed){
          const status=await missedCallDevice.status();if(!foreground())return;
          if(status==='roleRequired'){
            const assistant=await assistantNative.status();if(!foreground())return;
            Alert.alert('Qualified role required on the test device','Use the Android Assistant role if available, without replacing the Phone app. The separate Phone candidate option is only for controlled testing. Both need an installer-allowed call-log permission and separate Android confirmation.',[
              {text:'Cancel',style:'cancel'},...(assistant.roleAvailable&&!assistant.roleHeld&&assistant.unlocked?[{text:'Choose Assistant',onPress:()=>void (async()=>{if(foreground())try{await assistantNative.requestRole();}catch{setError('Assistant setup unavailable. Check Recents in your system Phone app.');}})()}]:[]),
              {text:'Phone test setup',onPress:()=>void (async()=>{if(foreground())try{await dialerPreview.open();}catch{setError('Phone setup unavailable. Check Recents in your system Phone app.');}})()}
            ]);
          }else setError(status==='permissionRequired'?'Call-log permission was not granted. Android may restrict it to installer-allowlisted apps. Check Recents in your Phone app.':
            status==='candidateRequired'?'Ordinary distribution does not request call-log access. Use Phone Recents; the controlled candidate must be separately qualified.':
            status==='foregroundRequired'?'Unlock the phone and return to Buddy before enabling missed calls.':
            'Missed-call history unavailable on this device. Check Recents in your Phone app.');
        }
      })}]);
    }}/></View>
    <View style={styles.row}><Text>Include recently saved jobs</Text><Switch accessibilityLabel="Include saved jobs" value={!!settings.includeJobs} disabled={busy} onValueChange={includeJobs => setSettings(s => ({ ...s, includeJobs }))} /></View>
    {settings.includeJobs && <Text>Up to five matches saved in the previous 24 hours. Does not run a new search or verify that jobs remain open.</Text>}
    <Text style={styles.heading}>Daily times</Text>
    <Text>Choose up to six daily times (24-hour entry).</Text>
    {times.map((time, i) => <View key={i} style={styles.row}>
      <TextInput style={[styles.input, { flex: 1 }]} accessibilityLabel={'Briefing time ' + (i + 1)} value={time} maxLength={5} editable={!busy} onChangeText={value => setSettings(s => ({ ...s, times: times.map((t, n) => n === i ? value : t) }))} />
      <Text>{wallTimeLabel(time)}</Text>
      {times.length > 1 && <Button title="Remove" disabled={busy} onPress={() => setSettings(s => ({ ...s, times: times.filter((_, n) => n !== i) }))} />}
    </View>)}
    {times.length < 6 && <Button title="Add briefing time" disabled={busy} onPress={() => setSettings(s => ({ ...s, times: [...times, ['08:00','12:00','18:00','21:00','06:00','15:00'].find(t => !times.includes(t)) ?? '09:00'] }))} />}
    {!validTimes && <Text>Enter distinct valid times.</Text>}
    <Text>Time zone for these times. The saved zone stays fixed when you travel; choose the device zone to change it.</Text>
    <TextInput style={styles.input} accessibilityLabel="Time zone" value={settings.timezone} autoCapitalize="none" editable={!busy} onChangeText={timezone => setSettings(s => ({ ...s, timezone }))} />
    <Button title={'Use device time zone (' + deviceTimezone() + ')'} disabled={busy} onPress={() => setSettings(s => ({ ...s, timezone: deviceTimezone() }))} />
    {!validScheduleTimezone(settings.timezone) && <Notice text="Choose a valid time zone." />}
    <View style={styles.row}><Text>Generic push notification</Text><Switch accessibilityLabel="Briefing push notifications" value={settings.push} disabled={busy} onValueChange={push => setSettings(s => ({ ...s, push, voiceCall: push && !!s.voiceCall }))} /></View>
    {settings.push && <View style={styles.row}><Text>Ringing voice briefing invitation</Text><Switch accessibilityLabel="Voice briefing invitation" value={!!settings.voiceCall} disabled={busy} onValueChange={voiceCall => setSettings(s => ({ ...s, voiceCall }))} /></View>}
    {settings.voiceCall && <Text>A sound-enabled alert invites you to answer inside Buddy. Android may silence alerts. No telephone call or automatic lock-screen audio.</Text>}
    <Text style={styles.heading}>Alarm on this phone</Text>
    {alarmStatus.supported ? <>
      <Text>Ring at saved briefing times, even when Buddy is not open. Answer, unlock if needed, and Buddy reads the briefing and listens for a question. No telephone call. Open Buddy at least once a week to refresh the schedule.</Text>
      <Text>{alarmStatus.enabled ? (alarmStatus.nextAt ? 'Next alarm: ' + nextRunLabel(new Date(alarmStatus.nextAt).toISOString(), savedTimezone) : alarmStatus.leaseExpired ? 'Alarm authorization expired. Refresh saved settings.' : 'Alarm enabled but not registered. Check permissions and refresh.') : 'Alarm is off on this phone.'}</Text>
      {alarmStatus.enabled && !!alarmStatus.snoozeAt && <Text>Snoozed until {new Date(alarmStatus.snoozeAt).toLocaleTimeString()}</Text>}
      {alarmStatus.enabled && alarmStatus.lastOutcome === 'missed'  && <Notice text="A previous briefing alarm missed its delivery window." />}
      {alarmStatus.enabled && alarmStatus.lastOutcome === 'post_failed' && <Notice text="Android could not post the previous alarm." />}
      {alarmStatus.enabled && alarmStatus.lastOutcome === 'registration_failed' && <Notice text="Android could not register an alarm. Check exact alarm permissions and refresh." />}
      {!alarmStatus.notifications && <Button title="Allow alarm notifications" disabled={busy} onPress={() => void action(() => briefingAlarm.permission('notifications'))} />}
      {!alarmStatus.exact && <Button title="Allow exact alarms" disabled={busy} onPress={() => void action(() => briefingAlarm.permission('exact'))} />}
      {!alarmStatus.fullscreen && <Button title="Allow full-screen alarm (optional)" disabled={busy} onPress={() => void action(() => briefingAlarm.permission('fullscreen'))} />}
      {!alarmStatus.fullscreen && <Text>Without full-screen access, answer from the alarm notification instead.</Text>}
      {!alarmStatus.audible && <Notice text="The alarm channel is silent. Enable its sound in Android notification settings." />}
      {alarmStatus.enabled ? <Button title="Turn off device alarm" disabled={busy} onPress={() => void action(async () => { await briefingAlarm.clear(owner); setAlarmStatus(await briefingAlarm.status(owner)); })} /> :
        <Button title="Enable alarm for saved times" disabled={busy || !saved?.enabled || !alarmStatus.exact || !alarmStatus.notifications} onPress={() => Alert.alert('Enable ringing briefings?', 'Buddy will schedule alarms on this phone for your saved briefing times. The alarm contains no private data. Answer and unlock to hear the briefing; voice recognition may use your speech provider. Android sound and lock-screen settings apply. Push alerts are separate; turn off the push voice invitation to avoid duplicate ringing.', [
          { text: 'Cancel', style: 'cancel' }, { text: 'Enable', onPress: () => void action(async () => { if (saved && focused.current && AppState.currentState === 'active') setAlarmStatus(await briefingAlarm.sync(owner, saved, true)); }) }
        ])} />}
    </> : <Text>Native alarms are unavailable in this build or on this device. Ordinary push invitations remain available.</Text>}
    <Button tone="primary" title="Save settings"  disabled={busy || !loaded || !validTimes || !validScheduleTimezone(settings.timezone) || (settings.enabled && (!available || (!settings.includeGmail && !settings.includeCalendar && !settings.includeJobs && !settings.includeReminders)))} onPress={save} />
    {nextRun && <Text>Saved next run: {nextRunLabel(nextRun, savedTimezone)}</Text>}
    {waitingAlarm && <Notice text="Waiting for the scheduled briefing to finish. No earlier briefing will be read." />}
    <Busy visible={busy} /><Notice text={error} />
    <Button title="Generate fresh briefing" disabled={busy||!saved?.enabled} onPress={()=>void action(async()=>{
      const stamp=generation.current;const item=await api.generateBriefing(Crypto.randomUUID());if(!foreground()||stamp!==generation.current)return;
      setItems(prev=>[item,...prev.filter(old=>old.slot!==item.slot)]);setInvitation(item);
    })}/>
    <Button title="Refresh" disabled={busy} onPress={() => void action(refresh)} />
    <Button tone="danger" title="Delete history and disable" disabled={busy} onPress={erase} />
    <Modal visible={!!invitation} transparent animationType="fade" onRequestClose={() => setInvitation(null)}>
      <View style={styles.overlay}><View style={styles.call}>
        <Text style={styles.heading}>Buddy is ready</Text>
        <Text>Your voice briefing</Text>
        <Button tone="primary" title="Answer and listen" disabled={voiceState.phase !== 'idle'} onPress={() => { if (invitation) startVoice(invitation); }} />
        <Button title="Answer and talk" disabled={voiceState.phase !== 'idle'} onPress={() => { if (invitation) startVoice(invitation, true); }} />
        <Text>Answer and talk reads your briefing and alternates listening and spoken replies. Say “end briefing” to stop. Other questions require chat review unless you enable AI follow-ups.</Text>
        <Button tone="danger" title="Dismiss"  onPress={() => setInvitation(null)} />
      </View></View>
    </Modal>
    {talking && <Modal visible animationType="fade" onRequestClose={stopVoice}><ScrollView contentContainerStyle={[styles.content, { flexGrow: 1, justifyContent: 'center' }]}><View style={styles.card}>
      <Text style={styles.heading}>Voice briefing · {conversationState.phase === 'processing' ? 'Thinking' : voiceState.phase === 'speaking' ? 'Speaking' : voiceState.phase === 'listening' ? 'Listening' : voiceState.phase === 'starting' || voiceState.phase === 'permission' ? 'Preparing microphone' : conversationState.phase === 'between' ? 'Preparing next turn' : 'Ready'}</Text>
      <Notice text={voiceState.error || conversationState.notice} />
      <Text>Ask about emails, schedule or saved jobs. Say “end briefing” to stop. No background microphone or automatic actions. Enable action proposals to schedule events or alarms with review.</Text>
      {answer ? <Text selectable>{answer}</Text> : null}
      <Notice text={error} />
      {proposal?.payload && <View style={styles.card}>
        <Text style={styles.heading}>Review proposal</Text>
        <Text selectable>{approvalAlarmDetail(proposal.payload)}</Text>
        <Text>Expires: {new Date(proposal.expiresAt).toLocaleString()}</Text>
        <Button title="Reject" tone="danger" disabled={busy} onPress={() => decideProposal('reject')} />
        <Button title={proposal.payload.kind === 'calendar_create' ? 'Approve (Google reminder)' : 'Approve Buddy alarm'} tone="primary" disabled={busy} onPress={() => decideProposal('approve')} />
        {proposal.payload.kind === 'calendar_create' && <Button title="Approve + Buddy alarm" disabled={busy} onPress={() => decideProposal('approve', true)} />}
        <Text>Approval registers or creates only the item shown. If permissions are missing, open Calendar &amp; alarms. Actual Android delivery must be verified on the device.</Text>
      </View>}
      {conversationState.phase === 'inactive' && voiceState.phase === 'idle' && !proposal ? <>
        <Button title="Repeat briefing" onPress={() => void action(async()=>{const response=await followup('Repeat briefing',false);if(response&&foreground()&&voice.snapshot().phase==='idle')void voice.speak(response,'briefing',outcome=>completePresentation(response,outcome));})} />
        <Button title="Continue voice conversation" onPress={askVoice} />
        {Platform.OS === 'android' && <Button title="Continue with system speech" onPress={askWithSystemSpeech} />}
        <Button title={actionMode ? 'Disable action proposals' : 'Enable Calendar and alarm proposals'} onPress={() => {
          if (actionMode) { actionRef.current = false; setActionMode(false); void api.revokeConsent('actions').catch(()=>setError('Could not confirm server revocation. Check connection and sign out if needed.')); } else enableActions();
        }} />
        {actionMode && <Text>Action mode: state the event or alarm and time. Buddy asks for missing details, then shows an approval. Enable AI follow-ups as well to ask general questions in the same conversation.</Text>}
        <Button title={aiEnabled ? 'Disable AI follow-ups' : 'Enable optional AI follow-ups'} onPress={() => {
          if (aiEnabled) { aiRef.current = false; if(memoryRef.current)void api.revokeConsent('memory').catch(()=>setError('Could not confirm server revocation.')); memoryRef.current = false; setMemoryEnabled(false); aiId.current = undefined; pendingDraftReference.current=undefined; selected.current=undefined; selectionHistory.current={}; setAiEnabled(false); } else enableAI();
        }} />
        {aiEnabled && <Button title={memoryEnabled ? 'Saved memory: On' : 'Saved memory: Off'} disabled={busy} onPress={() => {
          if (memoryEnabled) { memoryRef.current = false; setMemoryEnabled(false); aiId.current = undefined; void api.revokeConsent('memory').catch(()=>setError('Could not confirm server revocation.')); return; }
          const stamp = generation.current;
          Alert.alert('Use saved memory for AI questions?', 'Relevant saved memories may be sent to your configured AI provider with your question. No new memories are written. Turning this off starts a fresh follow-up conversation.', [
            { text: 'Cancel', style: 'cancel' }, { text: 'Enable', onPress: () => {
              if (foreground() && stamp === generation.current && aiRef.current && conversation.snapshot().phase === 'inactive') {
                memoryRef.current = true; setMemoryEnabled(true);
              }
            }}
          ]);
        }} />}
        <TextInput accessibilityLabel="Follow-up question" placeholder="Or type a follow-up question" value={question} maxLength={4000} onChangeText={setQuestion} />
        <Button title="Ask Buddy" disabled={!question.trim() || busy} onPress={() => {
          void action(async () => {
            const response = await followup(question.trim(), false);
            if (response && foreground() && voice.snapshot().phase === 'idle') void voice.speak(response, 'briefing',outcome=>completePresentation(response,outcome));
          });
        }} />
        {!aiEnabled&&question.trim()&&<Button title="Review question in chat" onPress={()=>reviewChat(question.trim())} />}
        {aiId.current && <Button title="Open AI follow-up chat" onPress={() => reviewChat('')} />}
      </> : !proposal && <>
        {voiceState.phase === 'listening' && <Button title="Finish question" onPress={() => voice.stopDictation()} />}
        {conversationState.phase === 'speaking' && <Button title="Skip to question" onPress={() => void conversation.interrupt()} />}
        <Button title="Pause voice" onPress={() => {
          generation.current++;
          if (conversation.snapshot().phase !== 'inactive') conversation.end('Voice paused.');
          else void voice.cancelBriefing();
        }} />
      </>}
      <Button tone="danger" title="End briefing" onPress={stopVoice} />
    </View></ScrollView></Modal>}
    <Text style={styles.heading}>History</Text>
    {loaded && !busy && !error && !items.length && <Text>No briefings yet.</Text>}
    {items.map(item => <View key={item.localDate + ':' + (item.slot ?? 'legacy')} style={styles.card}>
      <Text style={styles.heading}>{item.localDate}{item.slot && item.slot !== 'legacy' ? ' · ' + item.slot : ''}</Text>
      <Button title="Listen to briefing" disabled={voiceState.phase !== 'idle' || busy} onPress={() => startVoice(item)} />
      {item.sourceStatus === 'not_requested' ? null : item.sourceStatus === 'unavailable' ? <Text>Gmail unavailable for this briefing.</Text> : item.gmailDigest ? <View>
        <Text style={styles.subject}>Inbox digest · {item.gmailDigest.scanned} reviewed</Text>
        <Text>{Object.entries(item.gmailDigest.counts).filter(([, count]) => count > 0).map(([category, count]) => category + ': ' + count).join(' · ') || 'No messages returned.'}</Text>
        {!!item.gmailDigest.actionCount && <Text>{item.gmailDigest.actionCount} messages contain possible action requests.</Text>}
        {!item.gmailDigest.complete && <Text>Partial scan; more messages may exist or a page was unavailable.</Text>}
        {item.gmailDigest.highlights.map((highlight, index) => <View key={index} style={{ marginTop: 8 }}>
          <Text selectable style={styles.subject}>{highlight.actionCue ? 'Possible action: ' : ''}{highlight.subject}</Text>
          {!!highlight.excerpt && <Text selectable>{highlight.excerpt}</Text>}
          {highlight.actions?.map(action => <View key={action.kind}>
            <Text selectable>Possible {action.kind}: {action.evidence}</Text>
            {!!action.timing && <Text selectable>Timing mentioned: {action.timing} (verify in Gmail)</Text>}
          </View>)}
        </View>)}
        {(item.gmailDigest.presentationComplete===false||item.gmailDigest.scanned > item.gmailDigest.highlights.length) && <Text>Presentation is partial: showing {item.gmailDigest.highlights.length} highlights. Ask for more emails in the authorized briefing conversation.</Text>}
        {item.incrementalReview && item.gmailDigest.highlights.some(h=>h.category!=='security') && <Button title="Acknowledge displayed email highlights" onPress={()=>void action(async()=>{
          if(!foreground())return;
          const indices=item.gmailDigest!.highlights.flatMap((h,i)=>h.category==='security'?[]:[i]);
          await api.acknowledgeGmailHighlights(snapshotKey(item),indices);
          if(foreground())setError('Highlights acknowledged in Buddy. Gmail unread status is unchanged.');
        })}/>}
        <Text>Local keyword estimates. Check original emails before acting.</Text>
      </View> : !item.emails.length ? <Text>No matching emails.</Text> : item.emails.map(mail => <View key={mail.id}>
        <Text style={styles.subject}>{mail.subject || '(No subject)'}</Text><Text>{mail.from}</Text><Text>{mail.date}</Text>
      </View>)}
      {item.truncated && !item.gmailDigest && <Text>More matching emails may be available in Gmail.</Text>}
      {item.calendarStatus !== 'not_requested' && <Text style={styles.heading}>Calendar</Text>}
      {item.calendarStatus === 'unavailable' ? <Text>Calendar unavailable for this briefing.</Text> : item.calendarStatus === 'available' && (!item.events.length ? <Text>No upcoming events in this window.</Text> : item.events.map(event => <View key={event.id}>
        <Text style={styles.subject}>{event.title || '(No title)'}</Text>
        <Text>{event.allDay ? event.start + ' – ' + event.end + ' (all-day, end exclusive)' : new Date(event.start).toLocaleString() + ' – ' + new Date(event.end).toLocaleString()}</Text>
      </View>))}
      {item.jobsStatus === 'available' && <View><Text style={styles.heading}>Recently saved jobs</Text>
        {!item.jobs?.length ? <Text>No newly saved matches in this window.</Text> : item.jobs.map((job, i) => <Text key={i}>{job.title} · {job.company} · {job.location}</Text>)}
        <Text>Listings are saved observations, not verified as still open.{item.jobsTruncated ? ' More matches may be in Job discovery.' : ''}</Text></View>}
      {item.jobsStatus === 'unavailable' && <Text>Saved jobs unavailable for this briefing.</Text>}
      {item.calendarTruncated && <Text>More events may be available in Calendar.</Text>}
    </View>)}
  </ScrollView>;
}
const styles = StyleSheet.create({ content: { padding: 16, gap: 12 }, row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center', justifyContent: 'space-between' }, heading: { fontSize: 20, lineHeight: 28, fontWeight: '700', color: palette.ink }, input: { borderWidth: 1, borderColor: palette.border, padding: 10, borderRadius: 6 }, card: { backgroundColor: palette.surface, padding: 12, borderWidth: 1, borderColor: palette.border, borderRadius: 12, gap: 8 }, subject: { fontWeight: '600' }, overlay: { flex: 1, backgroundColor: '#0009', justifyContent: 'center', padding: 24 }, call: { backgroundColor: palette.surface, borderRadius: 24, padding: 24, gap: 20 } });
