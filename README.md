# Frappe Zkteco Bridge for Punches checkin and checkout

A robust, offline-first Electron and React desktop application designed to bridge the gap between ZKTeco biometric devices and your Frappe / ERPNext backend. It connects directly to your local hardware, securely local-caches attendance data, and seamlessly pushes check-in and check-out logs to your server.

## Table of Contents
1. [Overview](#1-overview)
2. [Prerequisites](#2-prerequisites)
3. [Development](#3-development)
4. [OTA Releases](#4-ota-releases)

---

## 1. Overview

### What it provides
*   **Direct Hardware Connection:** Connects and interacts directly with ZKTeco biometric models over TCP/IP to fetch physical punches.
*   **Offline-First Reliability:** Implements a local SQLite cache. Network outages or Frappe downtime will never result in lost attendance logs.
*   **Intelligent Syncing:** Provides both manual "Force ERP Push" and background auto-sync functionality, ignoring previously synced or double punches.
*   **Centralized Analytics:** Offers a local UI dashboard to review fetched device entries before they hit your external Frappe instance.
*   **Zero-Touch Reboots:** Includes a built-in configuration to automatically launch the application and resume synchronization pipelines on Windows/System startup.

### Usage
1.  Run the application on a network that can reach your local ZKTeco devices.
2.  Login via the application UI using your Frappe instance URL, API Key, and API Secret.
3.  Add your ZKTeco device endpoints to the manager (`IP:Port`).
4.  Optionally enable "Auto Sync" in the settings, or simply wait for the automatic polling intervals to capture and relay recent punches.

### Wi-Fi and terminals returning 6001

Use **Devices → Add Device** and enter the current IP shown on the terminal,
its port (usually `4370`), and its PC Connection Comm Key with all leading
zeroes. For an existing registration, use **Edit Device Settings → Wi-Fi IP**
to change the local connection without changing the ERP device ID. Clear the
field to use the registered address again.

Leave **Serial Number** blank for the built-in reader. For a terminal returning
`6001`, install the optional [read-only Python reader](https://github.com/mohnori/zkteco-native-reader)
separately on the computer running Electron and enter the exact terminal serial.
**Connect** authenticates and verifies the serial. **Access Logs → Import Logs**
downloads the records and applies the selected date range. Punches without an
IN/OUT direction (including code `255`) appear in Access Logs as **Unclassified**
and **Local only**. They stay out of the ERP queue even during retries. Repeat
imports preserve the original number of punches recorded in the same second.
Imported IN/OUT records follow the app's existing sync workflow.

#### Windows setup for the encrypted reader

The installer includes the adapter. Install the external reader separately
on each Windows PC that needs it. With Python 3 and Git on PATH, run these
commands once in PowerShell using the same account that runs Nexo Employees.

```powershell
$reader = Join-Path $env:APPDATA 'nexo-employees\zkteco-native-reader'
git clone https://github.com/mohnori/zkteco-native-reader.git "$reader"
git -C "$reader" checkout --detach 700d6d383cacbe71c11280e5d0d46dcb6bb58cf7
python -m pip install cryptography
python -I -c "import cryptography"
```

The last command checks that the Python installation can load the dependency
in isolated mode. Restart the app after changing PATH. The built-in reader
works without Python or Git.

#### Development setup

Use Python 3 with the `cryptography` package available to `python3 -I`
(`python -I` on Windows).
Run the following from the project directory to install the tested revision.

```sh
git clone https://github.com/mohnori/zkteco-native-reader.git .cache/zkteco-native-reader
git -C .cache/zkteco-native-reader checkout --detach 700d6d383cacbe71c11280e5d0d46dcb6bb58cf7
python3 -I -c "import cryptography"
```

For a packaged app, place that checkout in `zkteco-native-reader` inside
Electron's user data directory (on Linux, `~/.config/nexo-employees/`).
The adapter checks both Python source files against the pinned revision.
The reader supports 40-byte records and a maximum transfer of 2,000,000 bytes.
The terminal sends the full log before the app applies a date range.

---

## 2. Prerequisites

### Server-Side App Required: `attendance-bridge-module`
To run this application and successfully communicate with Frappe, you are required to install the `attendance-bridge-module`. It lives in its own repository and provides the custom endpoints necessary to accept the push logs from this app.

**Server Repo (Install & Server-Side Documentation):**  
[https://github.com/Nexo-ERP-Pvt-Limited/attendance-bridge-module](https://github.com/Nexo-ERP-Pvt-Limited/attendance-bridge-module)

**Install via Bench:**
```sh
cd /path/to/your/frappe-bench
bench get-app https://github.com/Nexo-ERP-Pvt-Limited/attendance-bridge-module
bench install-app attendance_bridge
bench migrate
```

> **Note:** All server‑side configuration, workflows, and ERP-end zkteco configurations belong deeply in that repository. This local Bridge repo focuses solely on the edge-networking for ZKTeco check-ins and check-outs, acting as the offline-first bridge.

---

## 3. Development

If you wish to contribute to the UI or Electron handlers:

```sh
# Install Dependencies
npm install

# Start the Development Server (Electron + Vite)
npm run dev
```

### Packaging / Build Release
To compile the raw React into static files and generate an executable for your platform (Linux/macOS natively):
```sh
npm run build
```

**Note on Windows Builds:**
The automated **GitHub Action** (`windows-build.yml`) compiles the Windows
x64 NSIS installer and its update metadata on a native Windows runner. Pushes
to `main` create downloadable workflow artifacts.

## 4. OTA Releases

Installed production builds check GitHub Releases shortly after startup and
every six hours. When an update finishes downloading, the user can install it
immediately or let it install automatically when the application closes.

To publish a production update:

1. Update the version in `package.json` and `package-lock.json`.
2. Commit and push the release changes.
3. Tag that commit with the same version and push the tag:

```sh
tag="v$(node -p 'require("./package.json").version')"
git tag -a "$tag" -m "$tag"
git push origin main "$tag"
```

The tag starts the Windows release workflow. It publishes the installer,
blockmap, and `latest.yml` to a public GitHub Release. Those three assets must
remain attached to the release for automatic updates to work.

> The GitHub repository and release assets must be publicly readable by the
> installed application. Code signing is also recommended before broad
> distribution to avoid Windows SmartScreen warnings.
