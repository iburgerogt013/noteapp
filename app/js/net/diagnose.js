// Uitleg in gewone taal waarom een rechtstreekse verbinding niet lukte.
//
// Beide apparaten zetten hun adressen ("kandidaten") in de verbindingscode:
//   host  – lokaal adres; telefoons verbergen dit vaak als "xxxx.local"
//   srflx – het internetadres van het netwerk, gevonden via STUN
// Daaruit kunnen we afleiden of de apparaten op hetzelfde netwerk zitten.

const isHidden = (c) => c.typ === 'host' && /\.local$/i.test(c.addr);

export function summarize(fields) {
  const cands = fields?.cands || [];
  const host = cands.filter((c) => c.typ === 'host');
  return {
    total: cands.length,
    hidden: host.filter(isHidden).length,
    visible: host.filter((c) => !isHidden(c)).length,
    publicIps: [...new Set(cands.filter((c) => c.typ === 'srflx' || c.typ === 'prflx').map((c) => c.addr))],
  };
}

/**
 * @returns {{reason: string, message: string, details: string}}
 */
export function explainFailure(local, remote) {
  const a = summarize(local);
  const b = summarize(remote);
  const sameNet = a.publicIps.length && b.publicIps.length
    ? a.publicIps.some((ip) => b.publicIps.includes(ip))
    : null;
  const describe = (s) => {
    const parts = [];
    parts.push(`${s.visible + s.hidden} lokaal adres${s.visible + s.hidden === 1 ? '' : 'sen'}${s.hidden ? ` (${s.hidden} verborgen)` : ''}`);
    parts.push(s.publicIps.length ? 'internetadres gevonden' : 'geen internetadres (STUN uit of geblokkeerd)');
    return parts.join(', ');
  };
  const details = [
    `Dit apparaat: ${describe(a)}.`,
    remote ? `Ander apparaat: ${describe(b)}.` : 'Ander apparaat: nog geen antwoord ontvangen.',
    `Zelfde netwerk: ${sameNet === null ? 'onbekend' : sameNet ? 'ja' : 'nee'}.`,
  ].join('\n');

  let reason;
  let message;
  if (!a.total || (remote && !b.total)) {
    reason = 'no-network';
    message = 'Een van de apparaten lijkt geen netwerkverbinding te hebben. Controleer of wifi aanstaat op beide apparaten.';
  } else if (sameNet === false) {
    reason = 'different-networks';
    message = 'De apparaten zitten op verschillende netwerken (bijvoorbeeld wifi en mobiel internet, of twee verschillende wifi-netwerken). Rechtstreeks verbinden lukt dan vaak niet. Zet beide op hetzelfde wifi-netwerk, of maak met één telefoon een hotspot en verbind het andere apparaat daarmee.';
  } else if (!a.publicIps.length && !b.publicIps.length && a.hidden + b.hidden > 0 && a.visible + b.visible === 0) {
    reason = 'hidden-no-stun';
    message = 'De apparaten verbergen hun lokale adres en STUN staat uit, waardoor ze elkaar niet kunnen vinden. Zet bij Instellingen → Verbinding “Ook verbinden via internet (STUN)” aan op beide apparaten en probeer opnieuw.';
  } else {
    reason = 'isolated';
    message = 'De apparaten kunnen elkaar op dit netwerk niet rechtstreeks bereiken. Dat gebeurt vaak op werk-, school- en gastnetwerken, die apparaten van elkaar afschermen. Oplossing: maak met één telefoon een hotspot, verbind het andere apparaat daarmee en probeer opnieuw.';
  }
  return { reason, message, details };
}
