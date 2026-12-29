"""Check Android application manifests AFTER Gradle merge, not Expo introspection."""
import argparse
import pathlib
import xml.etree.ElementTree as ET

ANDROID = "{http://schemas.android.com/apk/res/android}"
PREFIX = "com.mahapatraa.buddy.telephony."
RELEASE_FORBIDDEN = {"ANSWER_PHONE_CALLS", "READ_CALL_LOG", "WRITE_CALL_LOG"}
PREVIEW_REQUIRED = {"CALL_PHONE", "READ_PHONE_STATE", "POST_NOTIFICATIONS", "USE_FULL_SCREEN_INTENT"}

def attr(node, name):
    return node.get(ANDROID + name) if node is not None else None

def check_variant(root, variant, preview=False):
    # AGP directory shape varies; restrict to process<Variant>MainManifest output.
    task = f"process{variant.title()}MainManifest"
    paths = [p for p in root.rglob("AndroidManifest.xml") if task in p.parts and "merged_manifest" in p.parts]
    if len(paths) != 1:
        raise RuntimeError(f"Expected exactly one {variant} merged manifest, got {len(paths)}")
    manifest = ET.parse(paths[0]).getroot()
    permissions = {attr(p, "name") for p in manifest.findall("uses-permission")}
    app = manifest.find("application")
    service = next((e for e in app.findall("service") if attr(e, "name") == PREFIX + "BuddyInCallService"), None)
    assert attr(service, "permission") == "android.permission.BIND_INCALL_SERVICE", "Unprotected service"
    expected = "true" if preview else "false"
    assert attr(service, "enabled") == expected and attr(service, "exported") == expected, "Wrong service availability"
    dialer = next((e for e in app.findall("activity") if attr(e, "name") == PREFIX + "BuddyDialerActivity"), None)
    call_ui = next((e for e in app.findall("activity") if attr(e, "name") == PREFIX + "BuddyCallActivity"), None)
    actions = next((e for e in app.findall("receiver") if attr(e, "name") == PREFIX + "BuddyCallActionReceiver"), None)
    if preview:
        assert attr(dialer, "exported") == "true", "No opted-in dialer"
        assert any(attr(m, "name") == "android.telecom.IN_CALL_SERVICE_UI" and attr(m, "value") == "true" for m in service.findall("meta-data")), "Missing in-call UI metadata"
        assert any(attr(a, "name") == "android.telecom.InCallService" for f in service.findall("intent-filter") for a in f.findall("action")), "Missing in-call intent filter"
        dial_filters = [f for f in dialer.findall("intent-filter") if any(attr(a, "name") == "android.intent.action.DIAL" for a in f.findall("action")) and any(attr(c, "name") == "android.intent.category.DEFAULT" for c in f.findall("category"))]
        assert any(not f.findall("data") for f in dial_filters) and any(attr(d, "scheme") == "tel" for f in dial_filters for d in f.findall("data")), "Missing ACTION_DIAL qualification"
        assert attr(call_ui, "exported") == "false", "In-call UI must be private"
        assert attr(actions, "exported") == "false", "Call notification receiver must be private"
        missing = {"android.permission." + p for p in PREVIEW_REQUIRED} - permissions
        assert not missing, f"Preview missing permissions: {sorted(missing)}"
    else:
        assert dialer is None and call_ui is None and actions is None, f"{variant} exposes dialer components without preview"
        assert {"android.permission.CALL_PHONE", "android.permission.READ_PHONE_STATE", "android.permission.READ_CONTACTS"} <= permissions, "Missing optional outgoing call permissions"
        unexpected = {"android.permission." + p for p in RELEASE_FORBIDDEN} & permissions
        assert not unexpected, f"{variant} has phone-preview permissions: {sorted(unexpected)}"
        # M31.1 is a user-opted-in briefing alarm, not a release phone/dialer preview.
        # Allow the shared full-screen permission only with the private alarm surface
        # and the user-authorized exact-alarm permission. Dialer components stay absent.
        if "android.permission.USE_FULL_SCREEN_INTENT" in permissions:
            alarm_prefix = "com.mahapatraa.buddy.assistant."
            alarm = next((e for e in app.findall("activity") if attr(e, "name") == alarm_prefix + "BuddyBriefingAlarmActivity"), None)
            receiver = next((e for e in app.findall("receiver") if attr(e, "name") == alarm_prefix + "BuddyBriefingAlarmReceiver"), None)
            assert attr(alarm, "exported") == "false" and attr(receiver, "exported") == "false", "Full-screen alarms require private components"
            assert "android.permission.SCHEDULE_EXACT_ALARM" in permissions and "android.permission.USE_EXACT_ALARM" not in permissions, "Full-screen alarms require user-granted exact-alarm access"
    restricted = {"android.permission.WRITE_CALL_LOG", "android.permission.ANSWER_PHONE_CALLS"}
    if preview and variant == "debug":
        assert "android.permission.READ_CALL_LOG" in permissions, "Missing explicit debug-only call history permission"
    else:
        restricted.add("android.permission.READ_CALL_LOG")
    assert not restricted & permissions, "Unexpected call permissions"

if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("root", type=pathlib.Path)
    parser.add_argument("--default-debug", action="store_true", help="Verify regular debug without the preview opt-in")
    parser.add_argument("--release-candidate", action="store_true", help="Verify explicitly opted-in non-debuggable phone candidate")
    args = parser.parse_args()
    if args.release_candidate and args.default_debug:
        parser.error("Choose one manifest verification mode")
    if args.release_candidate:
        check_variant(args.root, "release", preview=True)
        print("Merged opted-in release dialer candidate manifest verified.")
    elif args.default_debug:
        check_variant(args.root, "debug", preview=False)
        print("Merged default debug dialer manifest verified.")
    else:
        check_variant(args.root, "debug", preview=True)
        check_variant(args.root, "release")
        print("Merged preview debug and release dialer manifests verified.")
