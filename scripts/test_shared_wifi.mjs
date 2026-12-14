// Tests sharing the phone companion's server on Wi-Fi (src/nya/sharedServer.ts, src/nya/coop.ts lanAddresses): a new
// CN device joins the save played last only while the server is shared and nothing else decides (the Players tab,
// CN_ACCOUNT_ID); the phone's Wi-Fi addresses from the app come first.
//   npx tsc
//   node scripts/test_shared_wifi.mjs
import fs from "fs"
import os from "os"
import path from "path"

const out = new URL("../out/", import.meta.url)
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "shared-wifi-"))
process.chdir(temp) // the save goes in <working folder>/.database

let failures = 0
const check = (name, ok, detail) => {
    console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : "  -> " + JSON.stringify(detail)}`)
    if (!ok) failures++
}

let getDatabase
try {
    getDatabase = (await import(new URL("data/index.js", out))).default.default
    const S = await import(new URL("nya/sharedServer.js", out))
    const A = await import(new URL("nya/activeAccounts.js", out))
    const C = await import(new URL("nya/coop.js", out))
    const db = getDatabase(0 /* Database.WDFP_DATA */)
    const account = (idp, lastLogin) => Number(db.prepare(`INSERT INTO accounts (app_id, first_login_time, idp_alias, idp_code, idp_id, reg_time, last_login_time, status)
        VALUES ('wf_cn', ?, ?, ?, ?, ?, ?, 'normal')`).run(lastLogin, idp, idp.split(":")[0], idp, lastLogin, lastLogin).lastInsertRowid)

    delete process.env.STARPOINT_SHARED_WIFI
    delete process.env.CN_ACCOUNT_ID
    check("no CN account yet: nothing to join", S.lastPlayedCnAccount() === null)
    const phone = account("cn:111", "2026-12-14T10:00:00.000Z")
    const older = account("cn:222", "2026-12-01T10:00:00.000Z")
    account("kakao:9", "2026-12-15T10:00:00.000Z") // a global app account, never joined by a CN device

    check("not shared: a new device makes its own account", S.sharedAccountForNewDevice() === null)
    process.env.STARPOINT_SHARED_WIFI = "1"
    check("shared: a new device joins the CN account played last", S.sharedAccountForNewDevice() === phone, S.sharedAccountForNewDevice())
    db.prepare("UPDATE accounts SET last_login_time = ? WHERE id = ?").run("2026-12-14T12:00:00.000Z", older)
    check("...the one played last, whichever that is", S.sharedAccountForNewDevice() === older)
    db.prepare("UPDATE accounts SET last_login_time = ? WHERE id = ?").run("2026-12-01T10:00:00.000Z", older)

    process.env.CN_ACCOUNT_ID = String(older)
    check("CN_ACCOUNT_ID set: it decides, not the sharing rule", S.sharedAccountForNewDevice() === null)
    delete process.env.CN_ACCOUNT_ID
    A.setChosenAccount("cn", older)
    check("the Players tab picked an account: it decides", S.sharedAccountForNewDevice() === null)
    A.setChosenAccount("cn", null)
    check("the Players tab says each device its own: no joining", S.sharedAccountForNewDevice() === null)
    fs.rmSync(path.join(temp, ".database", "active_accounts.json"), { force: true })
    check("the Players tab cleared: the sharing rule again", S.sharedAccountForNewDevice() === phone)

    process.env.STARPOINT_LAN_ADDRESSES = "192.168.1.50, nonsense, 10.0.0.7"
    const addresses = C.lanAddresses()
    check("the phone's Wi-Fi addresses from the app come first, junk left out", addresses[0] === "192.168.1.50" && addresses[1] === "10.0.0.7" && !addresses.includes("nonsense"), addresses)
    check("no address twice", new Set(addresses).size === addresses.length, addresses)
    delete process.env.STARPOINT_LAN_ADDRESSES
    check("without them: the device's own list", C.lanAddresses().every(a => /^\d{1,3}(\.\d{1,3}){3}$/.test(a)))

    // co-op on a shared server: each game connects back on the address it used
    process.env.COOP_HOST = ""
    check("co-op: the phone's own game (127.0.0.1) is sent to 127.0.0.1", C.coopHost("127.0.0.1:8000") === "127.0.0.1")
    check("co-op: another device (192.168.1.50) is sent to the phone's Wi-Fi address", C.coopHost("192.168.1.50:8000") === "192.168.1.50")
} catch (error) {
    console.error(error)
    failures++
} finally {
    try { getDatabase?.(0).close() } catch { }
    process.chdir(os.tmpdir())
    try { fs.rmSync(temp, { recursive: true, force: true }) } catch (e) { console.log(`temp folder left: ${temp} (${e.code})`) }
}

console.log(failures === 0 ? "All shared Wi-Fi tests passed." : `${failures} shared Wi-Fi test(s) failed.`)
process.exit(failures === 0 ? 0 : 1)
