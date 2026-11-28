#!/bin/sh
set -eu

cd "$(dirname "$0")/.."
root=$(pwd -P)
extension="$root/Universal-Offer-Hub"
if [ ! -e "$extension" ]; then
  unzip -q Universal-Offer-Hub.zip
fi
if git apply --check --directory=Universal-Offer-Hub pi/extension.patch 2>/dev/null; then
  git apply --directory=Universal-Offer-Hub pi/extension.patch
elif ! git apply --reverse --check --directory=Universal-Offer-Hub pi/extension.patch 2>/dev/null; then
  echo "The unpacked extension conflicts with the Pi patch. Use a clean checkout to prepare it." >&2
  exit 1
fi
cp pi/extension/amex-collector.html pi/extension/amex-collector.js "$extension/"
if [ "${1:-}" = "--prepare-only" ]; then
  exit 0
fi

node_bin=$(command -v node)
python3 - "$root" "$node_bin" <<'PY'
import hashlib
import json
import os
from pathlib import Path
import shlex
import sys

root = Path(sys.argv[1])
node = Path(sys.argv[2]).resolve()
extension = root / "Universal-Offer-Hub"
config = Path(os.environ.get("XDG_CONFIG_HOME") or Path.home() / ".config")
native = config / "google-chrome" / "NativeMessagingHosts"
units = config / "systemd" / "user"
private_data = Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local/share") / "offer-hub"
for folder in (native, units, private_data):
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)

runner = root / "pi" / "amex-refresh.cjs"
wrapper = private_data / "amex-native"
wrapper.write_text("#!/bin/sh\nset -eu\nexec " + shlex.join([str(node), str(runner), "--native"]) + "\n")
wrapper.chmod(0o700)
digest = hashlib.sha256(os.fsencode(extension.resolve())).hexdigest()[:32]
extension_id = digest.translate(str.maketrans("0123456789abcdef", "abcdefghijklmnop"))
host = "com.universal_offer_hub.amex"
(native / (host + ".json")).write_text(json.dumps({
    "name": host,
    "description": "Local writer for Universal Offer Hub Amex snapshots",
    "path": str(wrapper),
    "type": "stdio",
    "allowed_origins": ["chrome-extension://" + extension_id + "/"],
}, indent=2) + "\n")

def systemd_arg(value):
    return '"' + str(value).replace("\\", "\\\\").replace('"', '\\"').replace("$", "$$").replace("%", "%%") + '"'

(units / "offer-hub-amex-refresh.service").write_text(
    "[Unit]\nDescription=Refresh available Amex offers for Universal Offer Hub\n\n"
    "[Service]\nType=oneshot\nExecStart=/usr/bin/flock -n %t/offer-hub-amex-refresh.lock "
    + systemd_arg(node) + " " + systemd_arg(runner)
    + "\nTimeoutStartSec=4min\nUMask=0077\n"
)
(units / "offer-hub-amex-refresh.timer").write_text(
    "[Unit]\nDescription=Refresh Amex offers daily\n\n"
    "[Timer]\nOnCalendar=*-*-* 08:15:00 America/New_York\nRandomizedDelaySec=12h\n"
    "Persistent=true\nUnit=offer-hub-amex-refresh.service\n\n"
    "[Install]\nWantedBy=timers.target\n"
)
PY

systemctl --user daemon-reload
systemctl --user enable --now offer-hub-amex-refresh.timer
printf 'Load or reload the unpacked extension from %s in your Default Chrome profile.\n' "$extension"
