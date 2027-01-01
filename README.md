# AIDA64-REACTOR

**Turn a spare phone or tablet into a dedicated animated PC hardware telemetry display.**

REACTOR is an independent Windows-to-browser sensor dashboard. It reads AIDA64 shared memory locally, serves a lightweight responsive interface, and animates a containment core in real time as CPU and GPU workloads change.


## Download

**[Download AIDA64-REACTOR (ZIP)](https://github.com/BrianDz07/AIDA64-REACTOR/archive/refs/heads/main.zip)**

Extract the entire ZIP on your Windows PC. This is a source package: review and double-click `Build.cmd` to compile the application locally, then run `Start REACTOR.cmd`. See the quick start below for AIDA64 and phone setup. AIDA64 is not included; no precompiled installer is provided.

## Features

- Responsive portrait and landscape dashboard for a dedicated Android or iOS browser display.
- Live CPU and GPU temperature, utilization, clocks, fan speeds, RAM, storage temperatures and FPS when exported by AIDA64 or RTSS.
- GPU peak clock and an optional user-entered stock-clock comparison.
- Animated energy rings, particles, utilization arcs and cooling fans.
- Reactive visualization: CPU >= 70 C amber surge, >= 80 C red stage-two effect, GPU >= 80 C gold thermal event, high-load engagement at 90%, and a 10-second blue cooldown with hysteresis.
- Labeled simulated preview scenes; no hardware stress test is needed.
- Read-only, local first. No cloud account, third-party JavaScript, telemetry collection or hardware control endpoints.
- Build from auditable C# / HTML / CSS / JavaScript source. No Node.js packages required for operation.

The thresholds are visual events, not hardware protection limits or diagnoses.

## Requirements

- Windows x64 with .NET Framework 4.x and its C# compiler.
- A licensed/compatible AIDA64 edition supplying sensor shared memory. AIDA64 is not included with this project.
- A spare phone/tablet and a trusted private LAN if using remote display; a modern web browser.
- Optional Node.js for the included automated JavaScript tests.

## Quick start

1. Download or clone this repository, and extract it to a permanent folder on the Windows PC.
2. Open AIDA64 preferences. In **Hardware Monitoring > External Applications**, enable shared memory and select the temperature, load, clock, fan, memory, power and FPS sensors you want to export. Apply. Keep AIDA64 running in your signed-in desktop session.
3. Review and run **Build.cmd**. It compiles the two executables locally with the Windows .NET Framework compiler, then runs the bridge self-test. No installer, package downloads, or PowerShell commands are needed.
4. Double-click **Start REACTOR.cmd** (or REACTOR-Background.exe). Open **http://127.0.0.1:8766/** on the PC. LIVE indicates a connected sensor feed; WAITING indicates a missing or unavailable feed.

### Connect a second screen

The default configuration is loopback-only. For a trusted private LAN, edit reactor.conf in a text editor:

```ini
bind=auto
port=8766
```

Auto chooses a unique active private IPv4 with a default gateway. If the machine has multiple eligible interfaces, enter the exact private IPv4 of the intended LAN adapter instead. Restart the background executable after changing configuration. Open REACTOR-background.log to find the **Phone** URL, then open that address on a phone or tablet connected to the same LAN. The browser adapts to portrait or landscape. To avoid URL changes after power outages, reserve the PC's LAN address in your router.

Do not expose the server to the Internet, port-forward it, or use it on public Wi-Fi. The LAN mode provides unencrypted read-only HTTP, no user authentication, and is intended for a trusted home network. It binds to loopback and one explicit private IPv4, rejects off-subnet requests and unexpected Host headers, serves only fixed resources, and limits concurrent requests. Those safeguards do not make it an Internet-facing hardened service.

### Startup and fullscreen

- For silent startup, create a Windows Startup folder shortcut to REACTOR-Background.exe: open the per-user Startup folder from File Explorer using shell:startup, then create a shortcut to the executable. Ensure AIDA64 is configured to start at Windows sign-in as well.
- Configure your phone's browser/kiosk app to keep the display awake and use the dashboard URL as its start page. Use a suitable charging arrangement for always-on displays.
- To stop REACTOR, close the foreground console, or end REACTOR-Background.exe in Task Manager. To disable startup, remove the startup shortcut.

### Customize

Append ?name=MY-PC to the dashboard URL to display your own computer label (up to 20 letters, digits, spaces, underscores or hyphens).

- ?demo=1 runs the simulated sequence, clearly marked DEMO.
- ?demo=1&scene=thermal shows the 70+ C effect instantly.
- Use scene=stage2, scene=gpu, scene=load, scene=dual, or scene=cooldown for individual previews.
- Click **Return to live** or open the normal URL to leave demo mode.
- Press **REF** below GPU to enter your exact graphics card's stock boost-clock reference in MHz. The calculated difference from that reference is not proof that an overclock is enabled.
- The pause button reduces motion without hiding the readings.

## Troubleshooting

| Issue | Check |
|---|---|
| WAITING | AIDA64 is running, shared memory is enabled, and supported sensors are selected. Run REACTOR.exe --inspect from a console. |
| Phone cannot connect | Confirm the local PC page works. Check reactor.conf, the actual LAN address in the background log, and that both devices share the intended private network. If Windows prompts for network access, consider private-network access only; don't disable security software. |
| Data is stale or missing | Sensor IDs differ across configurations. Missing values remain blank rather than being invented. |
| FPS no signal | AIDA64/RTSS must export a supported game FPS sensor. Idle desktops and some game APIs may not report FPS. |
| No background window | This is intentional; view REACTOR-background.log or run REACTOR.exe in the foreground. |
| Security software flags a file | Leave protection enabled. Review the detection and source, do not run a quarantined file, and consult the security vendor if needed. |

## Architecture and validation

- Bridge.cs: read-only shared-memory parser, numeric sensor allow-list, normalized sensor labels, HTTP endpoints and LAN/Host restrictions.
- Background.cs: silent launcher, duplicate-start protection and explicit/automatic LAN configuration.
- public/: dashboard, CSS and canvas animation.
- Build.cmd: compile and self-test.
- Test events.cjs: event thresholds, hysteresis, cooldown and demo/live isolation.
- Test scenes.cjs: simulated DOM/canvas tests for all preview states. The tests are not a substitute for testing on the target browser/PC.

Run JavaScript tests with node "Test events.cjs" and node "Test scenes.cjs".

## Credits and affiliation

Created by BrianDz07 with AI-assisted development. An independent project, not affiliated with or endorsed by FinalWire or AIDA64. AIDA64 is a third-party product and its own license and terms apply.

## Copyright and permissions

Copyright (c) 2026 BrianDz07, to the extent applicable. All applicable rights reserved.

This repository is publicly viewable but does not currently grant an open-source software license. Public GitHub repositories remain subject to GitHub's Terms of Service, including its view/fork provisions, and applicable law. Installation and build instructions describe the technical workflow for authorized users. Contact the repository owner for permissions beyond those provided by law or the hosting platform.