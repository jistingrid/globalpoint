// Sharing the phone companion's server on Wi-Fi ("Share this server on Wi-Fi" on the companion's main screen): another
// device (a second phone, or an emulator on a PC) plays on this phone's save by pointing its game at the phone with a
// server.txt. companion-main.js turns it on when the app's switch is on: STARPOINT_SHARED_WIFI=1, LISTEN_HOST 0.0.0.0,
// and the phone's Wi-Fi addresses in STARPOINT_LAN_ADDRESSES (from Android, which knows them for sure).
//
// The CN game signs up by its device id, and a device the server hasn't seen gets a new, empty account
// (src/routes/api/cn.ts). On a shared server that's never what the player wants: a NEW device joins the save played
// last instead. Devices the server already knows keep their own account, and the Players tab's choice for the CN app
// (or CN_ACCOUNT_ID) still decides first.

import getDatabase, { Database } from "../data"
import { chosenAccount } from "./activeAccounts"

/** Whether this server is the companion's, shared on Wi-Fi. */
export const sharedOnWifi = (): boolean => process.env.STARPOINT_SHARED_WIFI === "1"

/**
 * The account a device the server has never seen joins on a shared server: the CN account played last. Null when the
 * server isn't shared, when the Players tab already decides for the CN app (an account, or "each device its own"),
 * when CN_ACCOUNT_ID is set, or when there's no CN account yet (the first device makes one, as usual).
 */
export function sharedAccountForNewDevice(): number | null {
    if (!sharedOnWifi()) return null
    if (chosenAccount("cn") !== undefined) return null
    if ((process.env.CN_ACCOUNT_ID ?? "").trim() !== "") return null
    return lastPlayedCnAccount()
}

/** The CN account that logged in last, or null. */
export function lastPlayedCnAccount(): number | null {
    const row = getDatabase(Database.WDFP_DATA).prepare(
        "SELECT id FROM accounts WHERE idp_code = 'cn' ORDER BY last_login_time DESC, id DESC LIMIT 1",
    ).get() as { id: number } | undefined
    return row?.id ?? null
}
