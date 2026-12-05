// Hybrid Logical Clock.
// Een tijdstempel is een string die je gewoon alfabetisch kunt vergelijken:
//   <fysieke tijd, base36, 10 tekens>.<teller, base36, 5 tekens>.<apparaat-id>
// Zo blijft de volgorde van wijzigingen kloppen, ook als de klokken van
// apparaten een beetje uit de pas lopen.

const PT_LEN = 10;
const C_LEN = 5;

export function formatHlc(pt, c, node) {
  return `${pt.toString(36).padStart(PT_LEN, '0')}.${c.toString(36).padStart(C_LEN, '0')}.${node}`;
}

export function parseHlc(s) {
  if (typeof s !== 'string') return null;
  const [a, b, ...rest] = s.split('.');
  if (!a || !b || !rest.length) return null;
  const pt = parseInt(a, 36);
  const c = parseInt(b, 36);
  if (!Number.isFinite(pt) || !Number.isFinite(c)) return null;
  return { pt, c, node: rest.join('.') };
}

/** Tijd (ms) die in een HLC-tijdstempel zit. */
export function hlcTime(s) {
  const p = parseHlc(s);
  return p ? p.pt : 0;
}

export function createClock(node, state = { pt: 0, c: 0 }, now = () => Date.now()) {
  let pt = state.pt || 0;
  let c = state.c || 0;
  return {
    node,
    /** Nieuwe tijdstempel voor een lokale wijziging. */
    tick() {
      const wall = now();
      if (wall > pt) {
        pt = wall;
        c = 0;
      } else {
        c += 1;
      }
      return formatHlc(pt, c, node);
    },
    /** Verwerk een tijdstempel van een ander apparaat, zodat onze volgende tick later is. */
    observe(hlc) {
      const r = parseHlc(hlc);
      if (!r) return;
      // Bescherming tegen een apparaat met een klok die ver in de toekomst staat.
      const limit = now() + 7 * 24 * 3600 * 1000;
      if (r.pt > limit) return;
      if (r.pt > pt || (r.pt === pt && r.c > c)) {
        pt = r.pt;
        c = r.c;
      }
    },
    state() {
      return { pt, c };
    },
  };
}
