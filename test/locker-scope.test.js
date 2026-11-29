const assert = require("node:assert/strict");
const { once } = require("node:events");
const { mkdtemp, writeFile, rm } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const test = require("node:test");
const express = require("express");
const { createLockerScope } = require("../structure/locker-scope.js");

test("shows only current-season cosmetics without modifying the saved locker", async t => {
    const path = await mkdtemp(join(tmpdir(), "lawin-locker-"));
    t.after(() => rm(path, { recursive: true, force: true }));
    const index = join(path, "cosmetics.json");
    await writeFile(index, JSON.stringify({ "athenacharacter:past": 3, "athenacharacter:current": 4 }));

    const profile = {
        items: {
            previous: { templateId: "AthenaCharacter:Past" },
            equipped: { templateId: "AthenaCharacter:Current" },
            unknown: { templateId: "AthenaDance:Unknown" },
            quest: { templateId: "Quest:Fixture" },
            locker: { templateId: "CosmeticLocker:Fixture", attributes: { slots: ["previous", "equipped"] } }
        },
        stats: { attributes: { favorite_character: "AthenaCharacter:Past" } }
    };
    const changes = [{ changeType: "fullProfileUpdate", profile }];
    const app = express();
    app.post("/current", createLockerScope("current", index), (_req, res) => res.json({ profileChanges: changes }));
    app.post("/all", createLockerScope("all"), (_req, res) => res.json({ profileChanges: changes }));
    const server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => server.close());

    async function request(mode, userAgent) {
        const response = await fetch(`http://127.0.0.1:${server.address().port}/${mode}?profileId=athena`, {
            method: "POST", headers: { "User-Agent": userAgent }
        });
        assert.equal(response.status, 200);
        return (await response.json()).profileChanges[0].profile;
    }

    const current = await request("current", "FortniteGame/++Fortnite+Release-4.5-CL-4159770 Windows");
    assert.deepEqual(Object.keys(current.items), ["equipped", "quest", "locker"]);
    assert.deepEqual(current.items.locker.attributes.slots, ["", "equipped"]);
    assert.equal(current.stats.attributes.favorite_character, "");
    assert.deepEqual(await request("all", "FortniteGame/++Fortnite+Release-4.5-CL-4159770 Windows"), profile);
    assert.deepEqual(await request("current", "Unknown build"), profile);
    assert.equal(profile.stats.attributes.favorite_character, "AthenaCharacter:Past");
});
