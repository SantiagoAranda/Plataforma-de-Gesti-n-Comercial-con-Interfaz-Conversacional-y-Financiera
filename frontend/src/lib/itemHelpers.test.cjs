const assert = require("node:assert/strict");
const test = require("node:test");
const { generateCreationId } = require("./itemHelpers.ts");

function withCrypto(cryptoValue, callback) {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "crypto");
  Object.defineProperty(globalThis, "crypto", {
    configurable: true,
    value: cryptoValue,
  });

  try {
    callback();
  } finally {
    if (descriptor) {
      Object.defineProperty(globalThis, "crypto", descriptor);
    } else {
      Reflect.deleteProperty(globalThis, "crypto");
    }
  }
}

test("generateCreationId uses crypto.randomUUID when available", () => {
  withCrypto(
    { randomUUID: () => "11111111-2222-4333-8444-555555555555" },
    () => {
      assert.equal(
        generateCreationId(),
        "11111111-2222-4333-8444-555555555555",
      );
    },
  );
});

test("generateCreationId creates an RFC 4122 v4 UUID with getRandomValues", () => {
  withCrypto(
    {
      getRandomValues: (bytes) => {
        bytes.fill(0);
        return bytes;
      },
    },
    () => {
      const id = generateCreationId();
      assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
      assert.equal(id, "00000000-0000-4000-8000-000000000000");
    },
  );
});

const { weekFromSchedule, setDayActive, copyDay } = require("./itemHelpers.ts");

test("F1.6-A week helpers: day off keeps ranges; copy to active days or to all six", () => {
  const week = weekFromSchedule([
    { weekday: "MON", startMinute: 485, endMinute: 725 },
    { weekday: "MON", startMinute: 840, endMinute: 1075 },
    { weekday: "WED", startMinute: 600, endMinute: 900 },
    { weekday: "FRI", startMinute: 600, endMinute: 660 },
  ]);
  assert.deepEqual(week.map((d) => d.active), [true, false, true, false, true, false, false]);

  const off = setDayActive(week, 4, false);
  assert.equal(off[4].active, false);
  assert.deepEqual(off[4].ranges, [{ start: "10:00", end: "11:00" }]);
  assert.deepEqual(setDayActive(off, 4, true)[4], week[4]);
  assert.deepEqual(setDayActive(week, 1, true)[1].ranges, [{ start: "08:00", end: "12:00" }]);

  const toActive = copyDay(off, 0, "active");
  assert.deepEqual(toActive[2].ranges, [{ start: "08:05", end: "12:05" }, { start: "14:00", end: "17:55" }]);
  assert.equal(toActive[4], off[4]); // day off: state and draft ranges untouched
  assert.equal(toActive[1], off[1]);
  assert.equal(toActive[0], off[0]); // source untouched
  assert.notEqual(toActive[2].ranges[0], off[0].ranges[0]);

  const toAll = copyDay(off, 0, "all");
  assert.ok(toAll.every((d) => d.active));
  assert.ok(toAll.every((d) => JSON.stringify(d.ranges) === JSON.stringify(week[0].ranges)));
  assert.equal(toAll[0], off[0]);
});
