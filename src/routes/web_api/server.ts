import { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import path from "path";
import { removeCharacterFromSaveSync } from "../../nya/removeCharacter"
import { getServerDate, getServerTimeMode, isServerTimeTicking, setServerTime } from "../../utils";
import { SendMail, MAIL_TYPE } from "../../nya/mail";
import { getBannerRotationStatus, goToBannerRotation, resumeBannerRotation, skipBannerRotation } from "../../lib/bannerRotation";
import { getAccountFromPlayerIdSync, getAccountPlayersSync, getAllPlayersSync, getPlayerFromAccountIdSync, getPlayerSync } from "../../data/wdfpData";
import { chosenAccount, setChosenAccount } from "../../nya/activeAccounts";
import { cnLinkedAccountId } from "../../lib/cnClient";
import { clearAccountClaim, getAccountClaim, setAccountClaim } from "../../nya/accountClaim";
import { ACCOUNT_CLAIM_MINUTES } from "../../lib/accountClaim";
import { resetPlayerActiveMissionSync, unlockPlayerActiveMissionSync } from "../../nya/activeMissionTools";
import activeMissionData from "../../../assets/active_missions.json";
import { getCampaignOverview, setCampaignSchedule } from "../../nya/campaignSchedule";
import { checkCnClockDependents, cnUpdateBusy, eventImagePath, getEventOverview, removeEventSchedule, removeEventSchedules, setEventSchedule, setEventSchedules } from "../../nya/eventSchedule";
import { createReadStream } from "fs";
import { startNextDaySync } from "../../nya/nextDay";
import { MAX_PLAYER_RANK, setPlayerRankSync, unlockAllChaptersSync } from "../../nya/saveSetup";
import { withRealTimeOfDay } from "../../lib/serverClock";
import { deleteNews, listNews, NEWS_CATEGORIES, saveNews } from "../../nya/news";
import { DROP_MULTIPLIER_MAX, DROP_MULTIPLIER_MIN, getDropMultiplier, setDropMultiplier } from "../../nya/dropSettings";
import { DEFAULT_GACHA_RATES, getGachaRates, resetGachaRates, setGachaRates } from "../../nya/gachaRates";
import { GAME_LANGUAGES, getGameLanguage, setGameLanguage } from "../../nya/gameLanguage";
import { ENEMY_MULTIPLIER_MAX, ENEMY_MULTIPLIER_MIN, getEnemyScaling, setEnemyScaling } from "../../nya/enemySettings";
import { getLastPartnerDraw, lanAddresses } from "../../nya/coop";
import { coopPartnerChoicesSync, setCoopPartnerPicksSync } from "../../nya/coopPartnerPicks";
import { sharedAccountForNewDevice, sharedOnWifi } from "../../nya/sharedServer";
import { checkImportedPoolSync, exportCoopPartnerPoolSync, getCoopPartnerPoolSync, setCoopPartnerPoolSync, starterPoolTeamsSync } from "../../nya/coopPartnerPool";
import { getServerSettings, setServerSettings } from "../../nya/serverSettings";
import { cnGiftStatus, DEFAULT_MESSAGE, deleteMailSchedule, exportMailSchedules, importMailSchedules, MAIL_DAYS, mailScheduleStatus, saveMailSchedule } from "../../nya/mailSchedule";
import { cnGiftSettings, setCnGiftRemoved, setCnGiftsOn } from "../../nya/cnGiftMails";

interface TimeQuery {
    time: string | undefined
}

/**
 * Reads a time from the dashboard's <input type="datetime-local">, which sends "YYYY-MM-DDTHH:MM"
 * (no seconds when they're 0) or "YYYY-MM-DDTHH:MM:SS". Times are UTC.
 *
 * @returns The date, or null if it isn't a real date in that format. `new Date(...)` never throws on
 * bad input: it returns an "Invalid Date" (which would break every page and API response that uses
 * the server time) or silently rolls an impossible date like Feb 30 over to the next month.
 */
const parseServerTime = (value: string): Date | null => {
    const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})(:\d{2})?$/.exec(value)
    if (match === null) return null
    const time = new Date(`${match[1]}${match[2] ?? ":00"}.000Z`)
    return isNaN(time.getTime()) || !time.toISOString().startsWith(match[1]) ? null : time
}

const badTimeReply = (reply: FastifyReply) => reply.status(400).send({
    "error": "Bad Request",
    "message": "Invalid time. Use the format YYYY-MM-DDTHH:MM or YYYY-MM-DDTHH:MM:SS (UTC)."
})

/** The banners an entry keeps where they are ({ skipBanners: [gacha ids] }), when given. */
const skipBannersOf = (body: { skipBanners?: unknown }) =>
    Array.isArray(body.skipBanners) && body.skipBanners.length > 0 ? { skipBanners: body.skipBanners.map(String) } : {}

const routes = async (fastify: FastifyInstance) => {

    fastify.get("/resetTime", async (request: FastifyRequest, reply: FastifyReply) => {
        // with the banner rotation on, "reset" hands the date back to the rotation
        if (resumeBannerRotation() === null) {
            try {
                // otherwise the server uses the real time again
                setServerTime(null)
                checkCnClockDependents()
            } catch (error) { }
        }

        return reply.redirect(`/`);
    })

    fastify.get("/time", async (request: FastifyRequest, reply: FastifyReply) => {
        const newTime = (request.query as TimeQuery).time
        if (!newTime) return reply.status(400).send({
            "error": "Bad Request",
            "message": "Invalid query parameters."
        })

        const time = parseServerTime(newTime)
        if (time === null) return badTimeReply(reply)

        setServerTime(time)
        checkCnClockDependents()

        return reply.redirect(`/`);
    })

    // keeps the server's date but sets its time of day to the real one (UTC), so the server's day
    // turns over with the real daily reset
    fastify.post("/time/match-real", async (_: FastifyRequest, reply: FastifyReply) => {
        const matched = new Date(withRealTimeOfDay(getServerDate().getTime(), Date.now()))
        setServerTime(matched)
        checkCnClockDependents()
        return reply.send({ "serverDate": getServerDate().toISOString() })
    })

    // the server date right now, whether it ticks, and where it comes from (rotation / set / real)
    fastify.get("/clock", async (_: FastifyRequest, reply: FastifyReply) => {
        return reply.send({
            "serverDate": getServerDate().toISOString(),
            "ticking": isServerTimeTicking(),
            "mode": getServerTimeMode()
        })
    })

    // ---- quest drop amount (src/nya/dropSettings.ts) ----

    const dropsReply = () => ({ multiplier: getDropMultiplier(), min: DROP_MULTIPLIER_MIN, max: DROP_MULTIPLIER_MAX })
    fastify.get("/drops", async (_: FastifyRequest, reply: FastifyReply) => reply.send(dropsReply()))
    fastify.post("/drops", async (request: FastifyRequest, reply: FastifyReply) => {
        try {
            setDropMultiplier(Number((request.body as { multiplier?: unknown } | undefined)?.multiplier))
        } catch (error) {
            return reply.status(400).send({ error: "Bad Request", message: (error as Error).message })
        }
        return reply.send(dropsReply())
    })

    // ---- enemy strength (src/nya/enemySettings.ts): HP and attack multipliers in the CN update ----

    const enemiesReply = (extra = {}) => ({ ...getEnemyScaling(), min: ENEMY_MULTIPLIER_MIN, max: ENEMY_MULTIPLIER_MAX, ...extra })
    fastify.get("/enemies", async (_: FastifyRequest, reply: FastifyReply) => reply.send(enemiesReply()))
    fastify.post("/enemies", async (request: FastifyRequest, reply: FastifyReply) => {
        const body = request.body as { hp?: unknown, atk?: unknown } | undefined
        try {
            const saved = setEnemyScaling(Number(body?.hp), Number(body?.atk))
            return reply.send(enemiesReply({ rebuilding: saved.rebuilding }))
        } catch (error) {
            return reply.status(400).send({ error: "Bad Request", message: (error as Error).message })
        }
    })

    // ---- summon rates by rarity (src/nya/gachaRates.ts) ----

    const ratesReply = () => ({ rates: getGachaRates(), defaults: DEFAULT_GACHA_RATES })
    // the companion's ready light: is the game update being rebuilt (wait before opening the game)?
    fastify.get("/status", async (_: FastifyRequest, reply: FastifyReply) => reply.send({ running: true, updateRebuilding: cnUpdateBusy() }))

    fastify.get("/gacha-rates", async (_: FastifyRequest, reply: FastifyReply) => reply.send(ratesReply()))
    fastify.post("/gacha-rates", async (request: FastifyRequest, reply: FastifyReply) => {
        const body = request.body as { rates?: unknown, reset?: unknown } | undefined
        try {
            if (body?.reset === true) resetGachaRates()
            else setGachaRates(body?.rates)
        } catch (error) {
            return reply.status(400).send({ error: "Bad Request", message: (error as Error).message })
        }
        return reply.send(ratesReply())
    })

    // ---- the CN game's language (src/nya/gameLanguage.ts) ----

    fastify.get("/game-language", async (_: FastifyRequest, reply: FastifyReply) => reply.send({ language: getGameLanguage(), languages: GAME_LANGUAGES }))
    fastify.post("/game-language", async (request: FastifyRequest, reply: FastifyReply) => {
        try {
            setGameLanguage((request.body as { language?: unknown } | undefined)?.language)
        } catch (error) {
            return reply.status(400).send({ error: "Bad Request", message: (error as Error).message })
        }
        return reply.send({ language: getGameLanguage(), languages: GAME_LANGUAGES })
    })

    // ---- daily paid beads and the never-ending mails (src/nya/serverSettings.ts) ----

    fastify.get("/settings", async (_: FastifyRequest, reply: FastifyReply) => reply.send(getServerSettings()))
    fastify.post("/settings", async (request: FastifyRequest, reply: FastifyReply) => {
        try {
            return reply.send(setServerSettings((request.body ?? {}) as { dailyPaidBeads?: unknown, infiniteMails?: unknown, realStamina?: unknown, autoNews?: unknown, dailyNews?: unknown, rescueRewards?: unknown, cnRankCap?: unknown, cnComeback?: unknown }))
        } catch (error) {
            return reply.status(400).send({ error: "Bad Request", message: (error as Error).message })
        }
    })

    // ---- phone connection file (server.txt, read by game build 23+): plays a phone against this
    // server over Wi-Fi. Only useful when the server listens on the network (LISTEN_HOST 0.0.0.0). ----

    const listenPort = () => Number.parseInt(process.env.LISTEN_PORT ?? "8000") || 8000
    const onNetwork = () => !["127.0.0.1", "localhost", "::1", ""].includes((process.env.LISTEN_HOST ?? "localhost").trim())
    fastify.get("/phone-connection", async (request: FastifyRequest, reply: FastifyReply) => {
        // opened from another device by the PC's address: that address works, so list it first
        const asked = (request.headers.host ?? "").replace(/:\d+$/, "")
        const addresses = lanAddresses()
        if (/^\d{1,3}(\.\d{1,3}){3}$/.test(asked) && !asked.startsWith("127.") && !addresses.includes(asked)) addresses.unshift(asked)
        // STARPOINT_COMPANION=1: the server runs inside the phone companion app. There this box shows only while the app
        // shares it on Wi-Fi ("Share this server on Wi-Fi"), for another device to play on the phone's save.
        const onPhone = process.env.STARPOINT_COMPANION === "1"
        // the save a device that hasn't played here yet gets (on a shared phone server: the one played last)
        const joins = sharedAccountForNewDevice()
        const joinsPlayer = joins === null ? null : getPlayerFromAccountIdSync(joins)
        return reply.send({ onPhone, shared: onPhone && sharedOnWifi() && onNetwork(), onNetwork: onNetwork(), listenHost: process.env.LISTEN_HOST ?? "localhost", port: listenPort(), addresses,
            newDeviceSave: joinsPlayer ? { accountId: joins, playerId: joinsPlayer.id, name: joinsPlayer.name } : null })
    })
    fastify.get("/phone-connection/server.txt", async (request: FastifyRequest, reply: FastifyReply) => {
        const host = String((request.query as { host?: string }).host ?? lanAddresses()[0] ?? "")
        if (!/^[A-Za-z0-9.-]+$/.test(host)) return reply.status(400).send({ error: "Bad Request", message: "Pick this PC's address first." })
        return reply
            .header("content-disposition", `attachment; filename="server.txt"`)
            .type("text/plain; charset=utf-8")
            .send(`# StarPoint server for World Flipper (game build 23 or newer)\r\n# Put this file in Android/obb/com.leiting.wf/ on the phone\r\n${host}:${listenPort()}\r\n`)
    })

    // ---- event schedule (see src/lib/eventSchedule.ts) ----

    // every event with its original and scheduled dates
    fastify.get("/events", async (_: FastifyRequest, reply: FastifyReply) => {
        return reply.send(getEventOverview())
    })

    // schedules an event: { key, start, end, moveBanners } with ISO dates (UTC)
    fastify.post("/events/schedule", async (request: FastifyRequest, reply: FastifyReply) => {
        const body = (request.body ?? {}) as { key?: unknown, start?: unknown, end?: unknown, moveBanners?: unknown, skipBanners?: unknown }
        const problem = await setEventSchedule({
            ...skipBannersOf(body),
            key: String(body.key ?? ""),
            start: String(body.start ?? ""),
            end: String(body.end ?? ""),
            moveBanners: body.moveBanners !== false
        })
        if (problem !== null) return reply.status(400).send({ "error": "Bad Request", "message": problem })
        return reply.send(getEventOverview())
    })

    // schedules several events at once: { entries: [{ key, start, end, moveBanners }] }
    fastify.post("/events/schedule-many", async (request: FastifyRequest, reply: FastifyReply) => {
        const list = ((request.body ?? {}) as { entries?: unknown }).entries
        if (!Array.isArray(list)) return reply.status(400).send({ "error": "Bad Request", "message": "No events were picked." })
        const problem = await setEventSchedules(list.map(item => {
            const body = (item ?? {}) as { key?: unknown, start?: unknown, end?: unknown, moveBanners?: unknown, skipBanners?: unknown }
            return { ...skipBannersOf(body), key: String(body.key ?? ""), start: String(body.start ?? ""), end: String(body.end ?? ""), moveBanners: body.moveBanners !== false }
        }))
        if (problem !== null) return reply.status(400).send({ "error": "Bad Request", "message": problem })
        return reply.send(getEventOverview())
    })

    // puts several events back on their original dates: { keys: [...] }
    fastify.post("/events/unschedule-many", async (request: FastifyRequest, reply: FastifyReply) => {
        const keys = ((request.body ?? {}) as { keys?: unknown }).keys
        if (!Array.isArray(keys) || (await removeEventSchedules(keys.map(String))) === 0) return reply.status(400).send({ "error": "Bad Request", "message": "None of those events are moved." })
        return reply.send(getEventOverview())
    })

    // an event or summon banner picture (copied from the game's files by scripts/gen_event_catalog.cjs)
    fastify.get("/event-image/:file", async (request: FastifyRequest, reply: FastifyReply) => {
        const file = (request.params as { file: string }).file
        const found = file.endsWith(".png") ? eventImagePath(file.slice(0, -4)) : null
        if (found === null) return reply.status(404).send({ "error": "Not Found" })
        reply.header("content-type", "image/png")
        reply.header("cache-control", "public, max-age=86400")
        return reply.send(createReadStream(found))
    })

    // ---- yearly seasonal campaigns (see src/lib/campaignSchedule.ts) ----

    fastify.get("/campaigns", async (_: FastifyRequest, reply: FastifyReply) => reply.send(getCampaignOverview()))

    // which seasonal login bonuses and free pulls repeat every year: { yearlyLoginBonuses: [...], yearlyFreePulls: [...] }
    fastify.post("/campaigns", async (request: FastifyRequest, reply: FastifyReply) => {
        const problem = await setCampaignSchedule(request.body ?? {})
        if (problem !== null) return reply.status(400).send({ "error": "Bad Request", "message": problem })
        return reply.send(getCampaignOverview())
    })

    // ---- News (the dashboard's News tab, src/nya/news.ts) ----

    fastify.get("/news", async (_: FastifyRequest, reply: FastifyReply) => reply.send({ posts: listNews(), categories: NEWS_CATEGORIES }))

    // adds a post ({ title, body, category, apps }) or changes one (with its id)
    fastify.post("/news", async (request: FastifyRequest, reply: FastifyReply) => {
        const saved = saveNews(request.body ?? {})
        if (typeof saved === "string") return reply.status(400).send({ "error": "Bad Request", "message": saved })
        return reply.send({ posts: listNews(), categories: NEWS_CATEGORIES, saved })
    })

    fastify.post("/news/delete", async (request: FastifyRequest, reply: FastifyReply) => {
        const id = Number(((request.body ?? {}) as { id?: unknown }).id)
        if (!deleteNews(id)) return reply.status(400).send({ "error": "Bad Request", "message": "That post doesn't exist." })
        return reply.send({ posts: listNews(), categories: NEWS_CATEGORIES })
    })

    // ---- Scheduled mail (the dashboard's Mail tab, src/nya/mailSchedule.ts) ----

    const mailOverview = () => {
        const account = cnLinkedAccountId()
        let playerId: number | null = null
        try { if (account !== null) playerId = getAccountPlayersSync(account)[0] ?? null } catch { }
        return {
            schedules: mailScheduleStatus(playerId),
            serverTime: getServerDate().toISOString(),
            activeAccount: account,
            activePlayer: playerId,
            days: MAIL_DAYS,
            defaultMessage: DEFAULT_MESSAGE,
            // CN's own gift mails (src/nya/cnGiftMails.ts): on unless turned off, minus the removed ones
            cnGifts: (() => {
                const settings = cnGiftSettings()
                const removed = new Set(settings.removed ?? [])
                return { on: !settings.off, gifts: cnGiftStatus(playerId).map(g => ({ ...g, removed: removed.has(g.id) })) }
            })(),
        }
    }

    fastify.get("/mail", async (_: FastifyRequest, reply: FastifyReply) => reply.send(mailOverview()))

    // adds a scheduled mail or changes one (with its id)
    fastify.post("/mail", async (request: FastifyRequest, reply: FastifyReply) => {
        try {
            saveMailSchedule((request.body ?? {}) as Record<string, unknown>)
        } catch (error) {
            return reply.status(400).send({ "error": "Bad Request", "message": (error as Error).message })
        }
        return reply.send(mailOverview())
    })

    // CN's gifts: { on } turns them all on or off; { id, removed } removes one gift or puts it back
    fastify.post("/mail/cn-gifts", async (request: FastifyRequest, reply: FastifyReply) => {
        const body = (request.body ?? {}) as { on?: unknown, id?: unknown, removed?: unknown }
        try {
            if (typeof body.on === "boolean") setCnGiftsOn(body.on)
            else setCnGiftRemoved(Number(body.id), body.removed === true)
        } catch (error) {
            return reply.status(400).send({ "error": "Bad Request", "message": (error as Error).message })
        }
        return reply.send(mailOverview())
    })

    fastify.post("/mail/delete", async (request: FastifyRequest, reply: FastifyReply) => {
        deleteMailSchedule(Number(((request.body ?? {}) as { id?: unknown }).id))
        return reply.send(mailOverview())
    })

    // the chosen scheduled mails (?ids=1,2; all without) as a file to share
    fastify.get("/mail/export", async (request: FastifyRequest, reply: FastifyReply) => {
        const raw = String(((request.query ?? {}) as { ids?: unknown }).ids ?? "").trim()
        const ids = raw ? raw.split(",").map(Number).filter(Number.isSafeInteger) : undefined
        reply.header("content-disposition", `attachment; filename="mail-schedule.json"`)
        return reply.type("application/json").send(JSON.stringify(exportMailSchedules(ids), null, 1))
    })

    // a shared file's mails added next to these: { data, mode: "now" | "next" } (what a past first send does)
    fastify.post("/mail/import", async (request: FastifyRequest, reply: FastifyReply) => {
        const body = (request.body ?? {}) as { data?: unknown, mode?: unknown }
        try {
            // a unit this server doesn't have (another setup's custom unit) is refused
            const units = new Set(((await require(path.join(__dirname, "..", "..", "..", "scripts", "unit_editor.cjs")).listUnits()) as { id: string }[]).map(u => Number(u.id)))
            const result = importMailSchedules(body.data, body.mode === "next" ? "next" : "now", id => units.has(id))
            return reply.send({ ...mailOverview(), imported: result })
        } catch (error) {
            return reply.status(400).send({ "error": "Bad Request", "message": (error as Error).message })
        }
    })

    // puts an event back on its original dates: { key }
    fastify.post("/events/unschedule", async (request: FastifyRequest, reply: FastifyReply) => {
        const key = String(((request.body ?? {}) as { key?: unknown }).key ?? "")
        if (!(await removeEventSchedule(key))) return reply.status(400).send({ "error": "Bad Request", "message": "That event isn't scheduled." })
        return reply.send(getEventOverview())
    })

    // ---- banner rotation (see src/lib/bannerRotation.ts) ----

    const rotationOffReply = (reply: FastifyReply) => reply.status(400).send({
        "error": "Bad Request",
        "message": "Banner rotation is not turned on. Set BANNER_ROTATION=\"true\" in the .env file and restart."
    })

    // shows the rotation's position, the server date, and the banners that are live right now
    // (the global app's StarPoint feature: the dashboard shows its card only when it's on, or DASHBOARD_BANNER_ROTATION="true")
    fastify.get("/rotation", async (_: FastifyRequest, reply: FastifyReply) => {
        const show = ["1", "true", "on", "yes"].includes((process.env.DASHBOARD_BANNER_ROTATION ?? "").trim().toLowerCase())
        return reply.send({ ...(getBannerRotationStatus() ?? { "enabled": false }), show })
    })

    // moves to the next banner now
    fastify.get("/rotation/next", async (_: FastifyRequest, reply: FastifyReply) => {
        const status = skipBannerRotation(1)
        return status === null ? rotationOffReply(reply) : reply.send(status)
    })

    // moves back to the previous banner now
    fastify.get("/rotation/previous", async (_: FastifyRequest, reply: FastifyReply) => {
        const status = skipBannerRotation(-1)
        return status === null ? rotationOffReply(reply) : reply.send(status)
    })

    // moves to the banner that started at or before a date (UTC), and keeps rotating from there
    fastify.get("/rotation/goto", async (request: FastifyRequest, reply: FastifyReply) => {
        const time = parseServerTime((request.query as TimeQuery).time ?? "")
        if (time === null) return badTimeReply(reply)
        const status = goToBannerRotation(time)
        return status === null ? rotationOffReply(reply) : reply.send(status)
    })

    // hands the date back to the rotation after it was set by hand
    fastify.get("/rotation/resume", async (_: FastifyRequest, reply: FastifyReply) => {
        const status = resumeBannerRotation()
        return status === null ? rotationOffReply(reply) : reply.send(status)
    })

    // Overview "Start the next day": the next login of every save starts a new day (src/nya/nextDay.ts)
    fastify.post("/nextDay", async (_: FastifyRequest, reply: FastifyReply) => {
        const { players } = startNextDaySync()
        return reply.send({ players, message: `Done. Close and reopen the game: its next login starts a new day (login bonus, daily missions and the other daily resets) for ${players === 1 ? "your save" : `all ${players} saves`}.` })
    })

    // save tools: clear every main story stage (all chapters open): { playerId }
    fastify.post("/save/unlockChapters", async (request: FastifyRequest, reply: FastifyReply) => {
        const playerId = Number(((request.body ?? {}) as { playerId?: unknown }).playerId)
        if (!Number.isInteger(playerId) || getPlayerSync(playerId) === null) return reply.status(400).send({ "error": "Bad Request", "message": "Invalid player." })
        const { newlyCleared, total } = unlockAllChaptersSync(playerId)
        return reply.send({ message: newlyCleared === 0
            ? `All ${total} story stages were already cleared.`
            : `Done: ${newlyCleared} story stages cleared (no clear rewards). Close and reopen the game.` })
    })

    // save tools: set the player rank (1-max): { playerId, rank }
    fastify.post("/save/rank", async (request: FastifyRequest, reply: FastifyReply) => {
        const body = (request.body ?? {}) as { playerId?: unknown, rank?: unknown }
        const playerId = Number(body.playerId), rank = Number(body.rank)
        if (!Number.isInteger(rank) || rank < 1 || rank > MAX_PLAYER_RANK) return reply.status(400).send({ "error": "Bad Request", "message": `The rank must be a whole number from 1 to ${MAX_PLAYER_RANK}.` })
        const result = Number.isInteger(playerId) ? setPlayerRankSync(playerId, rank) : null
        if (result === null) return reply.status(400).send({ "error": "Bad Request", "message": "Invalid player." })
        return reply.send({ message: `Done: rank ${result.from} -> ${result.to} (no rank-up rewards). Close and reopen the game.` })
    })

    // co-op partners (player page): the save's parties and its picks; POST { playerId, picks: [party|null, party|null] }
    fastify.get("/save/coopPartners", async (request: FastifyRequest, reply: FastifyReply) => {
        const playerId = Number(((request.query ?? {}) as { playerId?: unknown }).playerId)
        if (!Number.isInteger(playerId) || getPlayerSync(playerId) === null) return reply.status(400).send({ "error": "Bad Request", "message": "Invalid player." })
        return reply.send(coopPartnerChoicesSync(playerId))
    })
    fastify.post("/save/coopPartners", async (request: FastifyRequest, reply: FastifyReply) => {
        const body = (request.body ?? {}) as { playerId?: unknown, picks?: unknown }
        const playerId = Number(body.playerId)
        if (!Number.isInteger(playerId) || getPlayerSync(playerId) === null) return reply.status(400).send({ "error": "Bad Request", "message": "Invalid player." })
        if (!Array.isArray(body.picks)) return reply.status(400).send({ "error": "Bad Request", "message": "picks must be a list." })
        const picks = body.picks.map(p => p === null || p === undefined || p === "" ? null : Number(p))
        const result = setCoopPartnerPicksSync(playerId, picks)
        if (!result.ok) return reply.status(400).send({ "error": "Bad Request", "message": result.message })
        return reply.send({ picks: result.picks, message: result.picks.length === 0
            ? "Cleared: co-op partners are picked as before (NPC-named parties, then the strongest)."
            : "Saved. The next co-op room uses " + (result.picks.length === 2 ? "these two parties" : "this party first") + " as COM partners (no game restart needed)." })
    })

    // co-op partner pool (player page): the save's own COM partner teams, drawn at random by weight;
    // POST { playerId, teams: [...], elementBoost } replaces the whole pool (src/nya/coopPartnerPool.ts)
    fastify.get("/save/coopPool", async (request: FastifyRequest, reply: FastifyReply) => {
        const playerId = Number(((request.query ?? {}) as { playerId?: unknown }).playerId)
        if (!Number.isInteger(playerId) || getPlayerSync(playerId) === null) return reply.status(400).send({ "error": "Bad Request", "message": "Invalid player." })
        return reply.send({ ...getCoopPartnerPoolSync(playerId), lastRoom: getLastPartnerDraw(playerId) })
    })
    // the starter teams (assets/coop_partner_pool_starter.json) the editor's "Add starter teams" puts in the editor
    fastify.get("/save/coopPool/starter", async (_: FastifyRequest, reply: FastifyReply) => reply.send({ teams: starterPoolTeamsSync() }))
    // Export pool: the saved pool as a file (a plain download, so the phone companion's dashboard can save it too)
    fastify.get("/save/coopPool/export", async (request: FastifyRequest, reply: FastifyReply) => {
        const playerId = Number(((request.query ?? {}) as { playerId?: unknown }).playerId)
        if (!Number.isInteger(playerId) || getPlayerSync(playerId) === null) return reply.status(400).send({ "error": "Bad Request", "message": "Invalid player." })
        // unit names for people reading the file, when the game's tables are here (they are on a set-up server)
        let names: Map<number, string> | undefined
        try {
            // eslint-disable-next-line @typescript-eslint/no-require-imports
            const UE = require(path.join(__dirname, "..", "..", "..", "scripts", "unit_editor.cjs")) as { listUnits: () => Promise<{ id: string, name: string }[]> }
            names = new Map((await UE.listUnits()).map(u => [Number(u.id), u.name]))
        } catch { /* no game tables: the file has the ids only */ }
        reply.header("content-type", "application/json; charset=utf-8")
        reply.header("content-disposition", 'attachment; filename="coop-partner-pool.json"')
        return reply.send(JSON.stringify(exportCoopPartnerPoolSync(playerId, names), null, 1))
    })
    // Import teams: checks a file's teams (they go into the editor; nothing is saved here). Body: the file's JSON.
    fastify.post("/save/coopPool/check", async (request: FastifyRequest, reply: FastifyReply) => {
        const result = checkImportedPoolSync(request.body)
        if (result === null) return reply.status(400).send({ "error": "Bad Request", "message": "This file has no co-op partner teams in it." })
        return reply.send(result)
    })
    fastify.post("/save/coopPool", async (request: FastifyRequest, reply: FastifyReply) => {
        const body = (request.body ?? {}) as { playerId?: unknown, teams?: unknown, elementBoost?: unknown }
        const playerId = Number(body.playerId)
        if (!Number.isInteger(playerId) || getPlayerSync(playerId) === null) return reply.status(400).send({ "error": "Bad Request", "message": "Invalid player." })
        const result = setCoopPartnerPoolSync(playerId, body.teams, body.elementBoost)
        if (!result.ok) return reply.status(400).send({ "error": "Bad Request", "message": result.message })
        const on = result.pool.teams.filter(t => t.enabled).length
        return reply.send({ ...result.pool, message: on === 0
            ? "Saved. No team is on, so co-op partners come from your parties as before."
            : `Saved: ${on} team${on === 1 ? "" : "s"} on. The next co-op room draws its partners from the pool${on === 1 ? " (one team: the other partner comes from your parties)" : ""}. No game restart needed.` })
    })

    // reinstalled game: the next NEW guest login takes over this player's account: { playerId }
    fastify.post("/account/claim", async (request: FastifyRequest, reply: FastifyReply) => {
        const playerId = Number(((request.body ?? {}) as { playerId?: unknown }).playerId)
        const account = Number.isInteger(playerId) ? getAccountFromPlayerIdSync(playerId) : null
        if (account === null) return reply.status(400).send({ "error": "Bad Request", "message": "Invalid player." })
        const claim = setAccountClaim(account.id)
        return reply.send({ accountId: account.id, expiresMs: claim.expiresMs, message:
            `Done. Open the reinstalled game within ${ACCOUNT_CLAIM_MINUTES} minutes and log in as a guest: it will load this player.` })
    })
    // which account each app plays on (Players tab): { app: "global" | "cn", playerId: number | null }
    fastify.get("/account/active", async (_: FastifyRequest, reply: FastifyReply) => reply.send(activeAccountsReply()))
    fastify.post("/account/active", async (request: FastifyRequest, reply: FastifyReply) => {
        const body = (request.body ?? {}) as { app?: unknown, playerId?: unknown }
        if (body.app !== "global" && body.app !== "cn") return reply.status(400).send({ "error": "Bad Request", "message": "Pick an app." })
        let accountId: number | null = null
        if (body.playerId !== null && body.playerId !== undefined && body.playerId !== "") {
            const account = getAccountFromPlayerIdSync(Number(body.playerId))
            if (account === null) return reply.status(400).send({ "error": "Bad Request", "message": "That player doesn't exist." })
            accountId = account.id
        }
        setChosenAccount(body.app, accountId)
        return reply.send(activeAccountsReply())
    })
    fastify.get("/account/claim", async (_: FastifyRequest, reply: FastifyReply) => reply.send({ claim: getAccountClaim() }))
    fastify.post("/account/claim/cancel", async (_: FastifyRequest, reply: FastifyReply) => {
        clearAccountClaim()
        return reply.send({ claim: null })
    })

    // testing tool for active missions: makes one claimable for a player, or resets it
    fastify.get("/activeMission", async (request: FastifyRequest, reply: FastifyReply) => {
        const q = request.query as { playerId?: string, missionId?: string, action?: string };
        const playerId = Number(q.playerId);
        const missionId = Number(q.missionId);
        if (!q.playerId || !q.missionId || !Number.isInteger(playerId) || !Number.isInteger(missionId)
            || (q.action !== "unlock" && q.action !== "reset")) return reply.status(400).send({
                "error": "Bad Request",
                "message": "Invalid query parameters."
            });

        const missions = (activeMissionData as unknown as { missions: Record<string, { title: string }> }).missions;
        const mission = missions[String(missionId)];
        if (!mission) return reply.status(400).send({
            "error": "Bad Request",
            "message": `Unknown active mission: ${missionId}`
        });
        if (getPlayerSync(playerId) === null) return reply.status(400).send({
            "error": "Bad Request",
            "message": "Player not found."
        });

        if (q.action === "reset") {
            resetPlayerActiveMissionSync(playerId, missionId);
            return reply.send({
                "error": "Success",
                "message": `Reset mission ${missionId} (${mission.title}). It can be unlocked again.`
            });
        }

        const result = unlockPlayerActiveMissionSync(playerId, missionId);
        return reply.send({
            "error": "Success",
            "message": result === "unlocked"
                ? `Unlocked mission ${missionId} (${mission.title}). Restart the game to see it, then claim it from the missions screen.`
                : `Mission ${missionId} (${mission.title}) was already received. Reset it first to unlock it again.`
        });
    });

    // takes a unit out of a player's save (src/nya/removeCharacter.ts), e.g. before deleting a custom unit
    fastify.get("/removeCharacter", async (request: FastifyRequest, reply: FastifyReply) => {
        const q = request.query as { playerId?: string, characterId?: string }
        const playerId = Number(q.playerId), characterId = Number(q.characterId)
        if (!Number.isInteger(playerId) || !Number.isInteger(characterId)) return reply.status(400).send({
            "error": "Bad Request",
            "message": "Invalid query parameters."
        })
        const result = removeCharacterFromSaveSync(playerId, characterId)
        if (result === null) return reply.status(404).send({
            "error": "Not Found",
            "message": `Player ${playerId} doesn't have unit ${characterId}.`
        })
        return reply.send({
            "error": "Success",
            "message": `Removed unit ${characterId} from player ${playerId}`
                + (result.newLeader !== null ? `; the home unit is now ${result.newLeader}` : "")
                + `; ${result.partySlots} party slot(s) emptied, ${result.otherRecords} other record(s) and ${result.mails} unclaimed mail(s) removed. Restart the game.`
        })
    })

    fastify.get("/give", async (request: FastifyRequest, reply: FastifyReply) => {
        const q = request.query as { playerId: string, type: string, typeId?: string, number?: string, subject?: string, message?: string };
        // an optional title and message of your own (else the defaults below)
        const subject = (q.subject ?? "").trim().slice(0, 60), message = (q.message ?? "").trim().slice(0, 300);
        const text = (fallback: string) => ({ subject: subject || fallback, description: message || "From Web API" });
        // beads are currency, not an item: no id, just an amount
        const isBeads = q.type === "beads_paid" || q.type === "beads_free";
        if (!q.playerId || !q.type || (!q.typeId && !isBeads)) return reply.status(400).send({
            "error": "Bad Request",
            "message": "Invalid query parameters."
        });
        const playerId = parseInt(q.playerId);
        const typeId = isBeads ? 0 : parseInt(q.typeId!);
        const number = q.number ? parseInt(q.number) : 1;
        if (isNaN(playerId) || isNaN(typeId) || isNaN(number) || (isBeads && number < 1)) return reply.status(400).send({
            "error": "Bad Request",
            "message": "Invalid query parameters."
        });
        
        switch (q.type) {
            case "chara":
                SendMail(playerId, { ...text("Give Character"), type: MAIL_TYPE.CHARACTER, type_id: typeId, number })
                break;
            case "equip":
                SendMail(playerId, { ...text("Give Equipment"), type: MAIL_TYPE.EQUIPMENT, type_id: typeId, number })
                break;
            case "item":
                SendMail(playerId, { ...text("Give Item"), type: MAIL_TYPE.ITEM, type_id: typeId, number })
                break;
            case "beads_paid":
            case "beads_free":
                SendMail(playerId, {
                    ...text(`${q.type === "beads_paid" ? "Paid" : "Free"} beads * ${number}`),
                    type: q.type === "beads_paid" ? MAIL_TYPE.PAID_VIRTUAL_MONEY : MAIL_TYPE.FREE_VIRTUAL_MONEY,
                    number
                })
                break;
            default:
                return reply.status(400).send({
                    "error": "Bad Request",
                    "message": "Invalid query parameters."
                });
        }

        return reply.send({
            "error": "Success",
            "message": "Operation successful."
        });
    });
}

/** Every player, and the player each app plays on (null: the app's own login). */
function activeAccountsReply() {
    const playerOf = (accountId: number | null | undefined) => accountId == null ? null : getPlayerFromAccountIdSync(accountId)?.id ?? null
    return {
        players: getAllPlayersSync(0, 1000).map(player => ({ id: player.id, name: player.name })),
        global: playerOf(chosenAccount("global")),
        cn: playerOf(cnLinkedAccountId()),
    }
}

export default routes;
