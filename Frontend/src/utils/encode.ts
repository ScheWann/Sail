/** ENCODE signal tables published by the IGV team: one bigWig per row, tab-separated. */
export const ENCODE_TABLES = [
  {
    key: 'chip',
    label: 'ENCODE Signals - ChIP',
    url: 'https://raw.githubusercontent.com/igvteam/igv-data/refs/heads/main/data/encode/GRCh38.signals.chip.txt',
  },
  {
    key: 'other',
    label: 'ENCODE Signals - Other',
    url: 'https://raw.githubusercontent.com/igvteam/igv-data/refs/heads/main/data/encode/GRCh38.signals.other.txt',
  },
];

export const ENCODE_COLUMNS = [
  'Biosample', 'AssayType', 'Target', 'BioRep', 'TechRep', 'OutputType', 'Format', 'Lab', 'Accession', 'Experiment',
] as const;
const LINK_COLUMNS = ['HREF', 'trackUrl', 'url'] as const;

export type EncodeColumn = (typeof ENCODE_COLUMNS)[number];

export type EncodeTrack = Partial<Record<EncodeColumn | (typeof LINK_COLUMNS)[number], string>> & {
  Accession: string;
};

export function parseEncodeTable(text: string): EncodeTrack[] {
  const [headerLine = '', ...lines] = text.split('\n').filter((line) => line.trim() !== '');
  const header = headerLine.split('\t');
  const columns = [...ENCODE_COLUMNS, ...LINK_COLUMNS]
    .map((name) => [name, header.indexOf(name)] as const)
    .filter(([, index]) => index !== -1);
  return lines
    .map((line) => {
      const values = line.split('\t');
      return Object.fromEntries(columns.map(([name, index]) => [name, values[index]])) as EncodeTrack;
    })
    .filter((track) => track.Accession);
}

/** Absolute URL of an ENCODE track; the tables may give it site-relative. */
export function encodeTrackUrl(track: Pick<EncodeTrack, 'trackUrl' | 'HREF' | 'url'>): string | null {
  const path = (track.trackUrl || track.HREF || track.url)?.trim();
  if (!path) return null;
  if (/^https?:\/\//.test(path)) return path;
  return `https://www.encodeproject.org${path.startsWith('/') ? '' : '/'}${path}`;
}
