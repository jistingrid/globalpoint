package org.globalpoint.companion;

import java.io.File;
import java.io.FileOutputStream;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * "Play on another device's server" (main screen): writes or removes the game's server.txt, so this device's game plays
 * on another device's server, such as a phone that shares its server on Wi-Fi (SharedWifi), or a PC's.
 *
 * The game reads server.txt from /sdcard/Android/obb/com.leiting.wf/ first, then /sdcard/StarPoint/
 * (scripts/client_mod/as3/starpoint/ServerAddress.as). Android 11 and newer don't let other apps write in a game's OBB
 * folder, so this app writes StarPoint/server.txt, which the game reads with the All files access Setup gives it, and
 * updates or removes a server.txt it finds in the OBB folder, so an old one there can't win. Where it can't, it says so.
 */
final class RemoteServer {
    static final File OBB_FILE = new File("/sdcard/Android/obb/com.leiting.wf/server.txt");
    static final File STARPOINT_FILE = new File("/sdcard/StarPoint/server.txt");
    private static final Pattern ADDRESS = Pattern.compile("^([A-Za-z0-9.\\-]+)(?::(\\d{1,5}))?$");

    private RemoteServer() { }

    /**
     * The address in a server.txt's text, as the game reads it: the first line that isn't empty or a # comment;
     * "http://" in front, a trailing "/" or "/cn" and spaces are fine; no port means 8000. Null when there's none.
     */
    static String parse(String text) {
        if (text == null) return null;
        for (String raw : text.split("\n")) {
            String line = raw.replace("﻿", "").trim();
            if (line.isEmpty() || line.startsWith("#")) continue;
            line = line.replaceFirst("(?i)^https?://", "").replaceAll("/+$", "").replaceFirst("(?i)/cn$", "").replaceAll("/+$", "");
            Matcher m = ADDRESS.matcher(line);
            if (!m.matches()) return null;
            int port = m.group(2) != null ? Integer.parseInt(m.group(2)) : 8000;
            if (port < 1 || port > 65535) return null;
            return m.group(1) + ":" + port;
        }
        return null;
    }

    /** Where the game will play: the address from the server.txt it reads first, or null for this device's own server. */
    static String current() {
        for (File f : new File[]{OBB_FILE, STARPOINT_FILE}) {
            if (!f.isFile()) continue;
            String address = parse(read(f));
            return address != null ? address : "?"; // a file the game can't read (MainActivity says so)
        }
        return null;
    }

    private static String read(File f) {
        if (f.length() > 4096) return null;
        try (InputStream in = new FileInputStream(f)) {
            byte[] b = new byte[(int) f.length()];
            int n = 0, r;
            while (n < b.length && (r = in.read(b, n, b.length - n)) > 0) n += r;
            return new String(b, 0, n, StandardCharsets.UTF_8);
        } catch (IOException e) {
            return null;
        }
    }

    /** What reaching a server found. */
    enum Check { SHARED, SERVER, NOT_GLOBALPOINT, UNREACHABLE }

    /**
     * Asks the address for its dashboard's connection info (GET /api/server/phone-connection). Needs a background
     * thread. SHARED: a phone companion shared on Wi-Fi; SERVER: another GlobalPoint server (a PC's, say).
     */
    static Check check(String address) {
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL("http://" + address + "/api/server/phone-connection").openConnection();
            c.setConnectTimeout(4000);
            c.setReadTimeout(4000);
            if (c.getResponseCode() != 200) return Check.NOT_GLOBALPOINT;
            String body;
            try (InputStream in = c.getInputStream()) {
                byte[] b = new byte[8192];
                int n = 0, r;
                while (n < b.length && (r = in.read(b, n, b.length - n)) > 0) n += r;
                body = new String(b, 0, n, StandardCharsets.UTF_8);
            }
            if (!body.contains("\"onNetwork\"")) return Check.NOT_GLOBALPOINT;
            return body.contains("\"shared\":true") ? Check.SHARED : Check.SERVER;
        } catch (Exception e) {
            return Check.UNREACHABLE;
        } finally {
            if (c != null) c.disconnect();
        }
    }

    /** Writes server.txt for this address. Returns null when done, else why not (for the player). */
    static String use(String address) {
        String text = "# StarPoint server for World Flipper (written by StarPoint Companion)\n"
                + "# This device's game plays on the server below. To go back to this device's own server, use\n"
                + "# \"Back to this device's server\" in the companion, or delete this file.\n"
                + address + "\n";
        try {
            write(STARPOINT_FILE, text);
        } catch (IOException e) {
            return Tr.t("Couldn't write %s: %s. Check this app's storage access in Setup.", STARPOINT_FILE.getPath(), e.getMessage());
        }
        // the game reads the OBB folder's server.txt first: keep it the same, or out of the way
        if (OBB_FILE.exists()) {
            try {
                write(OBB_FILE, text);
            } catch (IOException e) {
                if (!OBB_FILE.delete())
                    return Tr.t("Written, but an older server.txt in Android/obb/com.leiting.wf/ comes first and this app can't change it. Delete it with a file manager (or adb).");
            }
        }
        return null;
    }

    /** Removes both server.txt files. Returns null when done, else why not. */
    static String clear() {
        boolean stuck = false;
        for (File f : new File[]{OBB_FILE, STARPOINT_FILE}) if (f.exists() && !f.delete()) stuck = true;
        return stuck ? Tr.t("A server.txt in Android/obb/com.leiting.wf/ couldn't be removed by this app. Delete it with a file manager (or adb).") : null;
    }

    private static void write(File f, String text) throws IOException {
        File dir = f.getParentFile();
        if (dir != null && !dir.isDirectory() && !dir.mkdirs()) throw new IOException("can't make " + dir.getPath());
        File tmp = new File(dir, f.getName() + ".tmp");
        try (FileOutputStream out = new FileOutputStream(tmp)) {
            out.write(text.getBytes(StandardCharsets.UTF_8));
        }
        if (!tmp.renameTo(f)) {
            if (!f.delete() || !tmp.renameTo(f)) { tmp.delete(); throw new IOException("can't replace " + f.getName()); }
        }
    }

    /** What the player typed, cleaned up like the game would read it, or null. Lower-case host for display. */
    static String normalize(String typed) {
        String address = parse(typed);
        return address == null ? null : address.toLowerCase(Locale.US);
    }
}
