// Schulferien werden von der OpenHolidays API (https://openholidaysapi.org) geladen
// und als Hintergrund-Events im Kalender angezeigt.

const SUBDIVISION = process.env.NEXT_PUBLIC_HOLIDAY_SUBDIVISION || 'DE-NW';
const CACHE_KEY = `familyboard-schoolholidays-${SUBDIVISION}`;

const style = {
  backgroundColor: '#F5F5F5',
  opacity: 0.1,
};

type BackgroundEvent = {
  title: string;
  start: string;
  end: string;
  style: typeof style;
};

type OpenHolidaysEntry = {
  startDate: string;
  endDate: string;
  name: { language: string; text: string }[];
};

// Vorjahr bis übernächstes Jahr, damit beim Blättern im Kalender genug Daten da sind
export function schoolHolidaysUrl(): string {
  const year = new Date().getFullYear();
  const params = new URLSearchParams({
    countryIsoCode: 'DE',
    subdivisionCode: SUBDIVISION,
    languageIsoCode: 'DE',
    validFrom: `${year - 1}-01-01`,
    validTo: `${year + 1}-12-31`,
  });
  return `https://openholidaysapi.org/SchoolHolidays?${params}`;
}

function toBackgroundEvents(entries: OpenHolidaysEntry[]): BackgroundEvent[] {
  return entries.map(entry => ({
    title:
      entry.name.find(n => n.language === 'DE')?.text ??
      entry.name[0]?.text ??
      'Ferien',
    start: entry.startDate,
    end: entry.endDate,
    style,
  }));
}

export function cachedSchoolHolidays(): BackgroundEvent[] {
  if (typeof window === 'undefined') return [];
  try {
    return JSON.parse(localStorage.getItem(CACHE_KEY) ?? '[]');
  } catch {
    return [];
  }
}

// Lädt die Ferien; bei Erfolg wird das Ergebnis im localStorage gecacht,
// damit der Kalender auch ohne Internet die zuletzt bekannten Ferien zeigt.
export async function fetchSchoolHolidays(url: string): Promise<BackgroundEvent[]> {
  const res = await fetch(url, { headers: { accept: 'application/json' } });
  if (!res.ok) throw new Error(`OpenHolidays API: ${res.status}`);
  const events = toBackgroundEvents(await res.json());
  localStorage.setItem(CACHE_KEY, JSON.stringify(events));
  return events;
}
