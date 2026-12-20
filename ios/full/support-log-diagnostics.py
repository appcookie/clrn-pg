"""仅输出专用模拟器客服相关日志的固定分类计数，不保存原始日志。"""

import json
import os
import plistlib
import re
import subprocess
import zipfile
from collections import Counter

SDK_MARKERS = ("freshchat", "freshworks")
UI_MARKERS = (
    "attempt to present", "already presenting", "view is not in the window hierarchy",
    "presentation is in progress", "unbalanced calls to begin/end appearance",
)
SDK_CATEGORIES = {
    "sdk_initialization": ("init", "configur", "app id", "app key", "domain"),
    "sdk_network": ("network", "timeout", "connection", "request", "response", "tls", "http"),
    "sdk_error": ("error", "failed", "failure", "exception", "invalid", "unauthoriz"),
}
ALL_MARKERS = SDK_MARKERS + UI_MARKERS


def counts(records):
    """只从限定的 SDK 或 UIKit 事件生成固定分类，不返回任何日志内容。"""
    result = Counter()
    for record in records:
        message = str(record.get("eventMessage", "")).lower()
        identity = " ".join(str(record.get(key, "")) for key in
                            ("subsystem", "category", "senderImagePath")).lower()
        if any(marker in message + " " + identity for marker in SDK_MARKERS):
            result["sdk_related"] += 1
            for name, markers in SDK_CATEGORIES.items():
                if any(marker in message for marker in markers):
                    result[name] += 1
        if any(marker in message for marker in UI_MARKERS):
            result["uikit_presentation"] += 1
    return {key: result[key] for key in ("sdk_related", *SDK_CATEGORIES, "uikit_presentation")}


def app_executable():
    with zipfile.ZipFile("ios/artifacts/release/ios-staging-simulator.zip") as archive:
        for name in archive.namelist():
            if name.endswith(".app/Info.plist"):
                info = plistlib.loads(archive.read(name))
                if info.get("CFBundleIdentifier") == "com.ac.laiwanDev":
                    return info["CFBundleExecutable"]
    raise ValueError("Application bundle not found")


def collect():
    udid = os.environ.get("IOS_SIMULATOR_UDID", "")
    if not re.fullmatch(r"[a-fA-F0-9-]{36}", udid):
        raise ValueError("Simulator not specified")
    predicate = " OR ".join(
        f'{field} CONTAINS[c] "{marker}"' for field in
        ("eventMessage", "subsystem", "category", "senderImagePath") for marker in ALL_MARKERS
    )
    # stdout remains in memory, stderr is discarded; failures cannot expose log text.
    process = subprocess.run(
        ["xcrun", "simctl", "spawn", udid, "log", "show", "--last", "20m", "--style", "json",
         "--info", "--debug", "--process", app_executable(), "--predicate", predicate],
        stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=60, check=True,
    )
    return counts(json.loads(process.stdout))


if __name__ == "__main__":
    try:
        print("[iOS support log categories]", json.dumps(collect(), sort_keys=True))
    except Exception:
        print("[iOS support log categories] unavailable")
