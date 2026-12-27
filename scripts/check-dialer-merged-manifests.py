"""Check Android application manifests AFTER Gradle merge, not Expo introspection."""
import pathlib
import sys
import xml.etree.ElementTree as ET

ANDROID = "{http://schemas.android.com/apk/res/android}"
PREFIX = "com.mahapatraa.buddy.telephony."
RELEASE_FORBIDDEN = {"CALL_PHONE", "READ_PHONE_STATE", "ANSWER_PHONE_CALLS", "READ_CALL_LOG", "WRITE_CALL_LOG", "USE_FULL_SCREEN_INTENT"}
PREVIEW_REQUIRED = {"CALL_PHONE", "READ_PHONE_STATE", "POST_NOTIFICATIONS", "USE_FULL_SCREEN_INTENT"}

def attr(node, name):
    return node.get(ANDROID + name) if node is not None else None

def check_variant(root, variant):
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
    preview = variant == "debug"
    expected = "true" if preview else "false"
    assert attr(service, "enabled") == expected and attr(service, "exported") == expected, "Wrong service availability"
    dialer = next((e for e in app.findall("activity") if attr(e, "name") == PREFIX + "BuddyDialerActivity"), None)
    if preview:
        assert attr(dialer, "exported") == "true", "No debug dialer"
        assert {"android.permission." + p for p in PREVIEW_REQUIRED} <= permissions, "Preview missing permissions"
    else:
        assert dialer is None, "Release exposes dialer"
        assert not {"android.permission." + p for p in RELEASE_FORBIDDEN} & permissions, "Release has phone-preview permissions"
    assert not {"android.permission.READ_CALL_LOG", "android.permission.WRITE_CALL_LOG", "android.permission.ANSWER_PHONE_CALLS"} & permissions, "Unexpected call permissions"

if __name__ == "__main__":
    root = pathlib.Path(sys.argv[1])
    for variant in ("debug", "release"):
        check_variant(root, variant)
    print("Merged debug and release dialer manifests verified.")
