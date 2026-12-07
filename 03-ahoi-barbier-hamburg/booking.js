/* Buchungs-Engine für die Demo-Salons (ohne Abhängigkeiten).
   Liest die Salon-Daten aus <script id="salon-data" type="application/json">, berechnet freie Zeiten,
   prüft Eingaben und speichert Buchungen im Browser. Die Oberfläche baut jede Seite selbst.
   shortcut: Buchungen liegen nur im localStorage des Besuchers (Demo) – für einen echten Salon
   book()/slots() auf server.js (/api/bookings, /api/slots) umstellen. */
(function (root) {
  const toMin = (t) => +t.slice(0, 2) * 60 + +t.slice(3);
  const hhmm = (m) => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
  const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

  // Demo-Realismus: ~25 % der Zeiten sind "schon vergeben" – fest pro Mitarbeiter/Tag/Uhrzeit, damit es bei jedem Besuch gleich aussieht
  function demoBusy(master, date, time) {
    let h = 2166136261;
    for (const c of master + date + time) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
    return (h >>> 0) % 100 < 25;
  }

  function freeSlots(cfg, bookings, masterId, serviceId, date, now = new Date()) {
    const master = cfg.masters.find((m) => m.id === masterId);
    const service = cfg.services.find((s) => s.id === serviceId);
    if (!master || !service || !master.services.includes(service.id)) return [];
    const day = new Date(date + 'T00:00');
    if (isNaN(day) || iso(day) !== date) return [];
    const hours = cfg.hours[day.getDay()]; // null = Ruhetag
    if (!hours) return [];
    const today = new Date(now);
    today.setHours(0, 0, 0, 0);
    const diff = Math.round((day - today) / 864e5);
    if (diff < 0 || diff >= cfg.daysAhead) return [];
    const nowMin = diff === 0 ? now.getHours() * 60 + now.getMinutes() : -1;
    const step = cfg.step || 30;
    const open = toMin(hours[0]);
    const close = toMin(hours[1]);
    const taken = bookings
      .filter((b) => b.master === master.id && b.date === date)
      .map((b) => [toMin(b.time), toMin(b.time) + b.min]);
    if (cfg.demo !== false) {
      for (let t = open; t < close; t += step) if (demoBusy(master.id, date, hhmm(t))) taken.push([t, t + step]);
    }
    const slots = [];
    for (let t = open; t + service.min <= close; t += step) {
      if (t > nowMin && !taken.some(([a, b]) => t < b && a < t + service.min)) slots.push(hhmm(t));
    }
    return slots;
  }

  const MSG = {
    name: ['Bitte geben Sie Ihren Namen an.', 'Sag uns bitte deinen Namen.'],
    phone: ['Bitte geben Sie eine gültige Telefonnummer an.', 'Bitte gib eine gültige Telefonnummer an.'],
    email: ['Bitte prüfen Sie Ihre E-Mail-Adresse.', 'Bitte prüf deine E-Mail-Adresse.'],
    consent: ['Bitte stimmen Sie der Datenverarbeitung zu.', 'Bitte stimm der Datenverarbeitung zu.'],
    taken: ['Dieser Termin ist leider gerade vergeben worden. Bitte wählen Sie eine andere Uhrzeit.', 'Der Termin ist gerade weg. Such dir bitte eine andere Uhrzeit aus.'],
  };

  function validate(d, du) {
    const i = du ? 1 : 0;
    if (!String(d.name ?? '').trim()) return MSG.name[i];
    if (!/^\+?[\d\s()/-]{6,20}$/.test(String(d.phone ?? '').trim())) return MSG.phone[i];
    const email = String(d.email ?? '').trim();
    if (email && !/^\S+@\S+\.\S+$/.test(email)) return MSG.email[i];
    if (d.consent !== true) return MSG.consent[i];
    return '';
  }

  const icsEsc = (s) => String(s).replace(/[\\,;]/g, '\\$&');

  if (typeof document !== 'undefined' && document.getElementById('salon-data')) {
    const cfg = JSON.parse(document.getElementById('salon-data').textContent);
    const KEY = 'demo-bookings:' + location.pathname;
    let memory = [];
    const load = () => {
      try {
        return JSON.parse(localStorage.getItem(KEY)) || [];
      } catch {
        return memory; // z. B. privater Modus ohne localStorage
      }
    };
    const save = (list) => {
      memory = list;
      try {
        localStorage.setItem(KEY, JSON.stringify(list));
      } catch {}
    };

    const icsMade = new Map(); // .ics-Link → Buchung, damit der Kalender-Button je Gerät das Richtige tut
    // "In Kalender eintragen": Android → Google Kalender (App); iPhone/PC → .ics als Blob (iOS-Safari ignoriert data:-Downloads)
    document.addEventListener('click', (e) => {
      const a = e.target.closest?.('a[download="termin.ics"]');
      const href = a?.getAttribute('href');
      const b = href && icsMade.get(href);
      if (!b) return;
      e.preventDefault();
      if (/Android/i.test(navigator.userAgent)) {
        const url = root.Booking.googleUrl(b);
        const w = root.open(url, '_blank'); // nicht 'noopener': damit liefert open() immer null
        if (w) w.opener = null; else location.href = url;
        return;
      }
      const ics = decodeURIComponent(href.slice(href.indexOf(',') + 1));
      const t = document.createElement('a');
      t.href = URL.createObjectURL(new Blob([ics], { type: 'text/calendar;charset=utf-8' }));
      t.download = 'termin.ics';
      document.body.append(t);
      t.click();
      t.remove();
      setTimeout(() => URL.revokeObjectURL(t.href), 60000);
    });

    root.Booking = {
      cfg,
      service: (id) => cfg.services.find((s) => s.id === id),
      master: (id) => cfg.masters.find((m) => m.id === id),
      mastersFor: (serviceId) => cfg.masters.filter((m) => m.services.includes(serviceId)),
      // die nächsten cfg.daysAhead Tage ab heute: { date: 'YYYY-MM-DD', day: Date, open: bool }
      days() {
        const out = [];
        for (let i = 0; i < cfg.daysAhead; i++) {
          const d = new Date();
          d.setHours(0, 0, 0, 0);
          d.setDate(d.getDate() + i);
          out.push({ date: iso(d), day: d, open: !!cfg.hours[d.getDay()] });
        }
        return out;
      },
      slots: (masterId, serviceId, date) => freeSlots(cfg, load(), masterId, serviceId, date),
      // erster freier Termin für Mitarbeiter + Leistung, oder null
      nextFree(masterId, serviceId) {
        for (const d of this.days()) {
          const s = this.slots(masterId, serviceId, d.date);
          if (s.length) return { date: d.date, time: s[0] };
        }
        return null;
      },
      // Öffnungszeiten von heute, wenn gerade geöffnet ist, sonst null
      openNow() {
        const now = new Date();
        const h = cfg.hours[now.getDay()];
        const m = now.getHours() * 60 + now.getMinutes();
        return h && m >= toMin(h[0]) && m < toMin(h[1]) ? h : null;
      },
      price: (s) => (s.from ? 'ab ' : '') + s.price + ' €',
      euro: (n) => n.toLocaleString('de-DE', { style: 'currency', currency: 'EUR' }),
      formatDate: (date, opts = { weekday: 'long', day: 'numeric', month: 'long' }) =>
        new Date(date + 'T00:00').toLocaleDateString('de-DE', opts),
      // d = { master, service, date, time, name, phone, email, consent } → { ok, booking } | { ok: false, error, taken? }
      async book(d) {
        await new Promise((r) => setTimeout(r, 700)); // Demo: kurze "Server"-Pause, damit der Ladezustand sichtbar ist
        const error = validate(d, cfg.du);
        if (error) return { ok: false, error };
        if (!freeSlots(cfg, load(), d.master, d.service, d.date).includes(d.time)) {
          return { ok: false, error: MSG.taken[cfg.du ? 1 : 0], taken: true };
        }
        const booking = {
          id: root.crypto?.randomUUID ? crypto.randomUUID() : String(Date.now()),
          master: d.master,
          service: d.service,
          date: d.date,
          time: d.time,
          min: this.service(d.service).min,
          name: String(d.name).trim().slice(0, 80),
          phone: String(d.phone).trim(),
          email: String(d.email ?? '').trim().slice(0, 120),
          createdAt: new Date().toISOString(),
        };
        save([...load(), booking]);
        return { ok: true, booking };
      },
      // "Meine Termine": kommende Buchungen aus diesem Browser, sortiert
      mine() {
        const now = new Date();
        return load()
          .filter((b) => new Date(b.date + 'T' + b.time) >= now)
          .sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
      },
      // Termin stornieren → true, wenn gefunden
      cancel(id) {
        const list = load();
        const rest = list.filter((b) => b.id !== id);
        save(rest);
        return rest.length < list.length;
      },
      // Link "In Kalender eintragen" (.ics) für eine Buchung: <a href=... download="termin.ics">
      icsUrl(b) {
        const s = this.service(b.service);
        const m = this.master(b.master);
        const at = (min) => b.date.replace(/-/g, '') + 'T' + hhmm(min).replace(':', '') + '00';
        const ics = [
          'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Salon Demo//DE', 'BEGIN:VEVENT',
          'UID:' + b.id,
          'DTSTAMP:' + new Date().toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z',
          'DTSTART:' + at(toMin(b.time)),
          'DTEND:' + at(toMin(b.time) + b.min),
          'SUMMARY:' + icsEsc(`${s.name} bei ${m.name} – ${cfg.name}`),
          'LOCATION:' + icsEsc(cfg.address),
          'BEGIN:VALARM', 'TRIGGER:-PT1H', 'ACTION:DISPLAY', 'DESCRIPTION:' + icsEsc(`${s.name} – ${cfg.name}`), 'END:VALARM',
          'END:VEVENT', 'END:VCALENDAR',
        ].join('\r\n');
        const url = 'data:text/calendar;charset=utf-8,' + encodeURIComponent(ics);
        icsMade.set(url, b);
        return url;
      },
      // Google-Kalender-Vorlage (Android: öffnet die Kalender-App, sonst calendar.google.com)
      googleUrl(b) {
        const s = this.service(b.service);
        const m = this.master(b.master);
        const at = (min) => b.date.replace(/-/g, '') + 'T' + hhmm(min).replace(':', '') + '00';
        return 'https://calendar.google.com/calendar/render?' + new URLSearchParams({
          action: 'TEMPLATE',
          text: `${s.name} bei ${m.name} – ${cfg.name}`,
          dates: at(toMin(b.time)) + '/' + at(toMin(b.time) + b.min),
          ctz: 'Europe/Berlin',
          location: cfg.address,
          details: `Termin bei ${cfg.name}, ${cfg.address}. Telefon: ${cfg.phone}`,
        });
      },
    };
  }

  if (typeof module !== 'undefined') module.exports = { freeSlots, validate, toMin, hhmm };
})(typeof window !== 'undefined' ? window : globalThis);
