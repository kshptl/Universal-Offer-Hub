# Offer Hub on a Raspberry Pi

The Pi integration reuses Offer Hub's Chrome extension and read-only MCP server. The Amex collector checks the Default Google Chrome profile once a day between 8:15 a.m. and 8:15 p.m. Eastern. It launches Chrome headless when the profile is closed and uses a temporary tab when it is already open.

## Install

1. Install Google Chrome, Node.js 18 or newer, Python 3, Git, and unzip. Run `./pi/install.sh` on a Pi that uses systemd user services. Use `./pi/install.sh --prepare-only` to unpack and patch the extension without installing or enabling the service.
2. In the Default Chrome profile, open `chrome://extensions`, enable Developer mode, and load the unpacked `Universal-Offer-Hub` directory. If that same directory was already installed, reload its extension card.
3. Sign in to Amex normally in that profile and complete any issuer verification. Run `systemctl --user start offer-hub-amex-refresh.service` for an immediate check. Check the result with `journalctl --user -u offer-hub-amex-refresh.service -n 20`. The collector reads available offers without adding them to cards and keeps the last complete snapshot if sign-in is needed or a refresh fails.

## Export Venture X and other extension offers

In the Offer Hub dashboard, enable the live copy and choose a private folder named `Offer Hub` under your home directory. For a different folder, set `OFFER_HUB_EXPORT_DIR` for the MCP launcher. The dashboard must create its first export before the MCP launcher is used.

Sign in to Capital One in the same browser, open **View all offers** from the account summary, and confirm the offers feed is set to **Venture X**. Run **CapitalOne Autopilot** from the Offer Hub popup. It reads the selected card’s offers and saves them to the live export. Repeat this import when you want a fresh Venture X snapshot. The daily timer checks Amex.

## Connect ChatGPT

Run `./pi/offer-hub-mcp` as a local stdio command in an [OpenAI Secure MCP Tunnel](https://developers.openai.com/api/docs/guides/secure-mcp-tunnels). Use an absolute path to this launcher in the tunnel profile. If Node is outside the service's PATH, set `OFFER_HUB_NODE` to its absolute path. Associate the tunnel with your ChatGPT workspace, then add it under **Plugins → Add custom MCP server → Tunnel**.

The MCP server combines the extension's export with the Pi's Amex snapshot. It reports when the latest Amex refresh could not establish current availability.
