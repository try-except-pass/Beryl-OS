# Beryl OS

Turn a Raspberry Pi Zero 2 W into a pocket travel router. It joins a private or public Wi-Fi network and shares it over
Ethernet, through a VPN. It runs OpenWrt 24.10 with GL.iNet's 4.x admin interface, adapted to the Pi.

It was built and tested with a Waveshare ETH/USB HUB HAT (B) for the Ethernet port. 
The HAT is optional: a USB-Ethernet adapter on the Pi's USB port works too.

## Features

- Joins any Wi-Fi network and shares it on the Ethernet port.
- VPN: WireGuard, OpenVPN and Tailscale, including Tailscale exit nodes.
- Kill switch: devices behind the router reach the internet only through the VPN. Without a VPN, nothing gets out.
- Hotel login pages: "Login Mode" opens the connection for up to 10 minutes so you can sign in.
- The router takes the time from your browser when you log in (the Pi has no clock battery).

## What you need

- Raspberry Pi Zero 2 W
- An Ethernet port for the Pi, either:
  - a Waveshare ETH/USB HUB HAT (B) (what this was tested with), or
  - a USB-Ethernet adapter plugged into the Pi's USB data port (the one marked "USB", through a micro-USB OTG adapter).
    Adapters with Realtek, ASIX or standard USB-Ethernet chips work.
- A microSD card (1 GB or more)
- A Windows PC with an Ethernet port or a USB-Ethernet adapter

## Build the image

You build the image yourself on Windows. It takes 10 to 20 minutes.

**1. Install Docker Desktop (only once).** Open PowerShell and run:

```powershell
winget install -e --id Docker.DockerDesktop
```

Restart Windows, open Docker Desktop once, accept its terms and wait until it says it's running.

**2. Build.** With Docker Desktop running, paste this into PowerShell:

```powershell
cd $HOME
Invoke-WebRequest https://github.com/try-except-pass/Beryl-OS/archive/refs/heads/main.zip -OutFile Beryl-OS.zip
Expand-Archive Beryl-OS.zip -DestinationPath . -Force
cd Beryl-OS-main
powershell -ExecutionPolicy Bypass -File .\build.ps1
```

When it's done, the image is `beryl_OS.img.gz` in the `Beryl-OS-main` folder in your user folder.

> **The build downloads GL.iNet's firmware for the Beryl AX (GL-MT3000) from GL.iNet's own server** and checks that it's
> the exact file this build was made for. If GL.iNet removes or changes that file, the build stops and says so. In that
> case, please [open an issue](https://github.com/try-except-pass/Beryl-OS/issues) and I'll share the built image.

## Set it up

1. Flash `beryl_OS.img.gz` to the microSD card with [balenaEtcher](https://etcher.balena.io), [Rufus](https://rufus.ie/en/), or
   [Raspberry Pi Imager](https://www.raspberrypi.com/software/). No need to unzip it.
2. Put the card in the Pi, connect your computer to the Pi's Ethernet port (HAT or adapter), and plug in the power.
3. After about a minute, open http://192.168.8.1 and choose an admin password (4 characters or more).
4. On the **Internet** page, join a Wi-Fi network. Then add a VPN under **VPN**.
5. If you use the Waveshare HAT, turn on **I'm using the Waveshare ETH/USB HUB HAT (B)** on the Internet page.

## Good to know

- The Pi has a single 2.4 GHz radio, so the router doesn't create its own Wi-Fi network. Connect devices over Ethernet.
- The HAT is sometimes not detected when the Pi powers up. Only unplugging the power and plugging it back in fixes
  that. With the HAT option on, the status LED blinks 3 times in a row when it happens.
- A wrong Wi-Fi password shows "Incorrect password." on the Internet page. A wrong VPN password doesn't: the VPN
  page keeps showing "Connecting...". If a VPN doesn't connect within a minute, check its password, or open the
  tunnel's "View Log" to see why.

## Not affiliated with GL.iNet

This project is not made or endorsed by GL.iNet. The admin interface is GL.iNet's work, and all rights to it remain
with GL.iNet. This repository doesn't contain it: the build downloads it from GL.iNet. Some help links in the interface
lead to GL.iNet's documentation.

## License

The code in this repository is licensed under the [GNU Affero General Public License v3.0](LICENSE).
