const { readFileSync } = require("node:fs");

const cosmeticTypes = new Set([
    "athenabackpack", "athenacharacter", "athenadance", "athenaemoji", "athenaglider",
    "athenaitemwrap", "athenaloadingscreen", "athenamusicpack", "athenapickaxe",
    "athenaskydivecontrail", "athenaspray", "cosmeticmimosa", "cosmeticshoes",
    "sparksaura", "sparksbass", "sparksdrums", "sparksguitar", "sparkskeyboard",
    "sparksmicrophone", "vehiclecosmetics_body", "vehiclecosmetics_booster",
    "vehiclecosmetics_drifttrail", "vehiclecosmetics_skin", "vehiclecosmetics_wheel",
    "junobuildingprop", "junobuildingset"
]);

function keepItem(item, season, introductions) {
    const template = item?.templateId?.toLowerCase();
    return !template || !cosmeticTypes.has(template.split(":", 1)[0]) ||
        introductions[template] === season;
}

function filterProfile(profile, season, introductions) {
    const removed = new Set();
    const items = {};
    for (const [id, item] of Object.entries(profile.items)) {
        if (keepItem(item, season, introductions)) {
            items[id] = item;
        } else {
            removed.add(id.toLowerCase());
            removed.add(item.templateId.toLowerCase());
        }
    }

    function clearHidden(value) {
        if (typeof value === "string") return removed.has(value.toLowerCase()) ? "" : value;
        if (Array.isArray(value)) return value.map(clearHidden);
        if (value && typeof value === "object") {
            return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, clearHidden(child)]));
        }
        return value;
    }

    for (const [id, item] of Object.entries(items)) {
        if (/^Cosmetic(Loadout|Locker):/i.test(item.templateId)) {
            items[id] = { ...item, attributes: clearHidden(item.attributes) };
        }
    }
    const attributes = { ...profile.stats.attributes };
    for (const key of Object.keys(attributes).filter(key => key.startsWith("favorite_"))) {
        attributes[key] = clearHidden(attributes[key]);
    }
    return { ...profile, items, stats: { ...profile.stats, attributes } };
}

function createLockerScope(mode, indexPath) {
    if (mode === "all") return (_req, _res, next) => next();
    if (mode !== "current" || !indexPath) {
        throw new Error("Set LAWIN_LOCKER_MODE to all or current and supply LAWIN_COSMETIC_INDEX for current mode");
    }

    const introductions = JSON.parse(readFileSync(indexPath, "utf8"));
    if (!introductions || Array.isArray(introductions) || typeof introductions !== "object" ||
        !Object.keys(introductions).length ||
        Object.values(introductions).some(value => !Number.isSafeInteger(value) || value < 1)) {
        throw new Error("The cosmetic index must map lowercase template IDs to introduction seasons");
    }

    return (req, res, next) => {
        const season = Number(/Release-(\d+)\./i.exec(req.get("User-Agent") || "")?.[1]);
        if (req.query.profileId !== "athena" || !Number.isSafeInteger(season) || season < 1) return next();

        const json = res.json.bind(res);
        res.json = body => {
            if (!Array.isArray(body?.profileChanges)) return json(body);
            const profileChanges = body.profileChanges.flatMap(change => {
                if (change.changeType === "fullProfileUpdate") {
                    return [{ ...change, profile: filterProfile(change.profile, season, introductions) }];
                }
                if (change.changeType === "itemAdded" && !keepItem(change.item, season, introductions)) return [];
                return [change];
            });
            return json({ ...body, profileChanges });
        };
        next();
    };
}

module.exports = { createLockerScope };
