package org.globalpoint.companion;

import android.content.Context;

import java.io.File;
import java.io.FileWriter;
import java.io.IOException;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/**
 * "Share this server on Wi-Fi" (main screen, the "shareWifi" setting, off by default): another device on the same
 * Wi-Fi (a second phone, or an emulator on a PC) plays on this phone's save, by pointing its game at this phone with a
 * server.txt from the dashboard. The server reads the switch at start from data/share_wifi.txt, which lists the phone's
 * Wi-Fi addresses (companion-main.js): it then listens on every address instead of 127.0.0.1 only. Anyone on the Wi-Fi
 * can then open the dashboard, so it stays off until the player turns it on.
 */
final class SharedWifi {
    static final String SETTING = "shareWifi";

    private SharedWifi() { }

    static File flagFile(Context c) { return new File(ServerFiles.dataDir(c), "share_wifi.txt"); }

    /**
     * This phone's local network IPv4 addresses (Wi-Fi first, then wired; never mobile data or VPNs), the usual home
     * ranges first. Read from the network interfaces, which needs no permission.
     */
    static List<String> addresses() {
        List<String> wifi = new ArrayList<>(), other = new ArrayList<>();
        try {
            for (NetworkInterface ni : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                if (!ni.isUp() || ni.isLoopback() || ni.isVirtual()) continue;
                String name = ni.getName() == null ? "" : ni.getName();
                // mobile data (rmnet, ccmni), VPNs (tun), and Android's own links (dummy, p2p) are no use to another device
                if (name.startsWith("rmnet") || name.startsWith("ccmni") || name.startsWith("tun") || name.startsWith("dummy") || name.startsWith("p2p")) continue;
                for (InetAddress a : Collections.list(ni.getInetAddresses())) {
                    if (!(a instanceof Inet4Address) || a.isLoopbackAddress() || !a.isSiteLocalAddress()) continue;
                    (name.startsWith("wlan") ? wifi : other).add(a.getHostAddress());
                }
            }
        } catch (Exception ignored) { }
        List<String> all = new ArrayList<>(wifi);
        all.addAll(other);
        Collections.sort(all, (x, y) -> rank(x) - rank(y));
        return all;
    }

    private static int rank(String address) {
        return address.startsWith("192.168.") ? 0 : address.startsWith("10.") ? 1 : 2;
    }

    /** Writes or removes data/share_wifi.txt to match the setting; the server reads it when it starts. */
    static void writeFlag(Context c, boolean on) {
        File f = flagFile(c);
        if (!on) {
            if (f.exists() && !f.delete()) ServerFiles.log(c, "[companion] couldn't remove " + f.getName());
            return;
        }
        f.getParentFile().mkdirs();
        try (FileWriter w = new FileWriter(f)) {
            for (String a : addresses()) w.write(a + "\n");
        } catch (IOException e) {
            ServerFiles.log(c, "[companion] couldn't turn on Wi-Fi sharing: " + e.getMessage());
        }
    }
}
