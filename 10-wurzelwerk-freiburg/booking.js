/* Buchungs-Engine für die Demo-Salons (ohne Abhängigkeiten).
   Liest die Salon-Daten aus <script id="salon-data" type="application/json">, berechnet freie Zeiten,
   prüft Eingaben und speichert Buchungen im Browser. Die Oberfläche baut jede Seite selbst.
   shortcut: Buchungen liegen nur im localStorage des Besuchers (Demo) – für einen echten Salon
   book()/slots() auf server.js (/api/bookings, /api/slots) umstellen. */
(function (root) {
  const toMin = (t) => +t.slice(0, 2) * 60 + +t.slice(3);
  const hhmm = (m) => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
  // Mehrere Leistungen in einem Termin: IDs mit "+" verbunden ("herren+bart") oder als Array
  const ids = (s) => [...new Set(Array.isArray(s) ? s : String(s ?? '').split('+'))].filter(Boolean);
  function combo(cfg, s) {
    const list = ids(s).map((id) => cfg.services.find((x) => x.id === id));
    if (!list.length || list.some((x) => !x)) return undefined;
    if (list.length === 1) return list[0];
    const sum = (k) => list.reduce((a, x) => a + x[k], 0);
    return { id: list.map((x) => x.id).join('+'), name: list.map((x) => x.name).join(' + '), min: sum('min'), price: sum('price'), from: list.some((x) => x.from), parts: list };
  }
  const offers = (m, svc) => (svc.parts || [svc]).every((x) => m.services.includes(x.id));

  // Erinnerungen per SMS und E-Mail: 2 Std. und 1,5 Std. vorher. Was beim Buchen schon vorbei ist, entfällt
  // (wer 1 Std. 50 Min. vorher bucht, bekommt nur die 1,5-Std.-Erinnerung).
  const REMIND = [120, 90];
  function planReminders(b, now = new Date()) {
    const start = new Date(b.date + 'T' + b.time);
    return REMIND.map((min) => ({ min, at: new Date(start - min * 6e4) }))
      .filter((r) => r.at >= now)
      .map((r) => ({ min: r.min, at: r.at.toISOString(), sms: !!b.phone, email: !!b.email }));
  }

  const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

  // Demo-Realismus: ~25 % der Zeiten sind "schon vergeben" – fest pro Mitarbeiter/Tag/Uhrzeit, damit es bei jedem Besuch gleich aussieht
  function demoBusy(master, date, time) {
    let h = 2166136261;
    for (const c of master + date + time) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
    return (h >>> 0) % 100 < 25;
  }

  function freeSlots(cfg, bookings, masterId, serviceId, date, now = new Date()) {
    const master = cfg.masters.find((m) => m.id === masterId);
    const service = combo(cfg, serviceId);
    if (!master || !service || !offers(master, service)) return [];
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

  // Zuletzt gebuchter Termin, solange er noch bevorsteht (Bestätigung bleibt nach Neuladen/Zurück stehen)
  const lastBooking = (list, id, now = new Date()) => (id && list.find((b) => b.id === id && new Date(b.date + 'T' + b.time) >= now)) || null;

  const icsEsc = (s) => String(s).replace(/[\\,;]/g, '\\$&');

  if (typeof document !== 'undefined' && document.getElementById('salon-data')) {
    const cfg = JSON.parse(document.getElementById('salon-data').textContent);
    const KEY = 'demo-bookings:' + location.pathname;
    const LAST = 'demo-last:' + location.pathname;
    let memory = [], lastMem = null;
    const setLast = (id) => {
      lastMem = id;
      try { id ? localStorage.setItem(LAST, id) : localStorage.removeItem(LAST); } catch {}
    };
    const getLast = () => { try { return localStorage.getItem(LAST); } catch { return lastMem; } };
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
      // id darf mehrere Leistungen enthalten ("herren+bart" oder Array): Namen, Minuten und Preise werden summiert
      service: (id) => combo(cfg, id),
      master: (id) => cfg.masters.find((m) => m.id === id),
      // nur wer ALLE gewählten Leistungen anbietet
      mastersFor: (serviceId) => { const s = combo(cfg, serviceId); return s ? cfg.masters.filter((m) => offers(m, s)) : []; },
      reminders: planReminders,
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
      // service: eine ID, "a+b" oder ['a', 'b']; booking.reminders = geplante SMS/E-Mail-Erinnerungen
      async book(d) {
        await new Promise((r) => setTimeout(r, 700)); // Demo: kurze "Server"-Pause, damit der Ladezustand sichtbar ist
        const error = validate(d, cfg.du);
        if (error) return { ok: false, error };
        const svc = combo(cfg, d.service);
        if (!svc || !freeSlots(cfg, load(), d.master, svc.id, d.date).includes(d.time)) {
          return { ok: false, error: MSG.taken[cfg.du ? 1 : 0], taken: true };
        }
        const booking = {
          id: root.crypto?.randomUUID ? crypto.randomUUID() : String(Date.now()),
          master: d.master,
          service: svc.id,
          date: d.date,
          time: d.time,
          min: svc.min,
          price: svc.price,
          name: String(d.name).trim().slice(0, 80),
          phone: String(d.phone).trim(),
          email: String(d.email ?? '').trim().slice(0, 120),
          createdAt: new Date().toISOString(),
        };
        booking.reminders = planReminders(booking);
        save([...load(), booking]);
        setLast(booking.id);
        return { ok: true, booking };
      },
      // "Meine Termine": kommende Buchungen aus diesem Browser, sortiert
      mine() {
        const now = new Date();
        return load()
          .filter((b) => new Date(b.date + 'T' + b.time) >= now)
          .sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
      },
      // Bestätigung des zuletzt gebuchten Termins wieder anzeigen: Buchung oder null (vorbei, abgesagt, "neuer Termin")
      last: () => lastBooking(load(), getLast()),
      // "Noch einen Termin buchen": die Bestätigung nicht mehr zurückholen
      forget: () => setLast(null),
      // Termin stornieren → true, wenn gefunden
      cancel(id) {
        if (getLast() === id) setLast(null);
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
          ...REMIND.flatMap((min) => ['BEGIN:VALARM', `TRIGGER:-PT${min}M`, 'ACTION:DISPLAY', 'DESCRIPTION:' + icsEsc(`In ${min === 120 ? '2 Std.' : '1,5 Std.'}: ${s.name} – ${cfg.name}`), 'END:VALARM']),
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

  if (typeof module !== 'undefined') module.exports = { freeSlots, validate, toMin, hhmm, combo, planReminders, REMIND, lastBooking };
})(typeof window !== 'undefined' ? window : globalThis);
