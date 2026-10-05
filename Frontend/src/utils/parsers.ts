import type { Vec3 } from './bestView';

export interface HicContact {
  ibp: number;
  jbp: number;
  fq: number;
}

export interface ChromHMMBin {
  state: string;
  binStart: number;
  binEnd: number;
  center: number;
  beadIndex: number;
  length: number;
}

export interface RankedSample {
  sampleId: number;
  pearson: number | null;
}

export interface Gene {
  symbol: string;
  start: number;
  end: number;
  orientation: string;
}

const QUOTED_COMMA = /,(?=(?:[^"]*"[^"]*")*[^"]*$)/;

/** Trimmed, unquoted values of one CSV line; commas inside double quotes are kept. */
export function splitCsvLine(line: string): string[] {
  if (!/["']/.test(line)) return line.split(',').map((value) => value.trim());
  return line
    .split(QUOTED_COMMA)
    .map((value) => value.trim().replace(/^"(.*)"$/, '$1').replace(/^'(.*)'$/, '$1').trim());
}

/** Header (lower-cased, whitespace removed) and data lines of a CSV file. */
export function readCsv(text: string): { header: string[]; lines: string[] } {
  const [headerLine = '', ...lines] = text.trim().split('\n');
  return { header: splitCsvLine(headerLine.toLowerCase().replace(/\s/g, '')), lines };
}

/** Bead coordinates of the given samples in a 3D position CSV, each sample ordered by start_value. */
export function parseBeadPositions(text: string, sampleIds: Iterable<number>): Map<number, Vec3[]> {
  const wanted = new Set(sampleIds);
  const { header, lines } = readCsv(text);
  const [sampleCol, startCol, xCol, yCol, zCol] = ['sampleid', 'start_value', 'x', 'y', 'z'].map((name) =>
    header.indexOf(name),
  );
  const rows = new Map<number, Array<{ start: number; position: Vec3 }>>();
  for (const line of lines) {
    const values = splitCsvLine(line);
    const sampleId = parseInt(values[sampleCol], 10);
    if (values.length < header.length || !wanted.has(sampleId)) continue;
    const coordinate = (col: number) => {
      const value = parseFloat(values[col]);
      return Number.isFinite(value) ? value : 0;
    };
    const sample = rows.get(sampleId) ?? [];
    sample.push({
      start: parseInt(values[startCol], 10),
      position: [coordinate(xCol), coordinate(yCol), coordinate(zCol)],
    });
    rows.set(sampleId, sample);
  }
  return new Map(
    [...rows].map(([sampleId, sample]) => [
      sampleId,
      sample.sort((a, b) => a.start - b.start).map((row) => row.position),
    ]),
  );
}

const HIC_COLUMNS = ['cell_line', 'chrid', 'ibp', 'jbp', 'fq', 'fdr', 'rawc'];

/** Contacts of a Hi-C CSV with columns cell_line, chrid, ibp, jbp, fq, fdr and rawc. */
export function parseHicCsv(text: string): { contacts: HicContact[]; error?: string } {
  const { header, lines } = readCsv(text);
  if (lines.length === 0) return { contacts: [], error: 'CSV must have header and at least one data row' };
  const missing = HIC_COLUMNS.find((name) => !header.includes(name));
  if (missing) return { contacts: [], error: `Missing required column: ${missing}. Found: ${header.join(', ')}` };

  const [ibpCol, jbpCol, fqCol] = ['ibp', 'jbp', 'fq'].map((name) => header.indexOf(name));
  const contacts: HicContact[] = [];
  for (const line of lines) {
    const values = splitCsvLine(line);
    const ibp = parseInt(values[ibpCol], 10);
    const jbp = parseInt(values[jbpCol], 10);
    if (values.length < header.length || Number.isNaN(ibp) || Number.isNaN(jbp)) continue;
    const fq = parseFloat(values[fqCol]);
    contacts.push({ ibp, jbp, fq: Number.isNaN(fq) ? 0 : fq });
  }
  return contacts.length > 0 ? { contacts } : { contacts, error: 'No valid data rows found' };
}

/** Rows of a ChromHMM bins CSV, as written by the backend's /api/tracks/process-chromhmm. */
export function parseChromHMMBins(text: string): ChromHMMBin[] {
  const { header, lines } = readCsv(text);
  const [stateCol, startCol, endCol, centerCol, beadCol, lengthCol] = [
    'state', 'bin_start', 'bin_end', 'center', 'bead_index', 'length',
  ].map((name) => header.indexOf(name));
  return lines
    .map(splitCsvLine)
    .filter((values) => values.length >= 7)
    .map((values) => ({
      state: values[stateCol],
      binStart: parseInt(values[startCol], 10),
      binEnd: parseInt(values[endCol], 10),
      center: parseInt(values[centerCol], 10),
      beadIndex: parseInt(values[beadCol], 10),
      length: parseInt(values[lengthCol], 10),
    }));
}

/** Samples of a ranking CSV (sample_id, pearson) in file order. */
export function parseRankedSamples(text: string): RankedSample[] {
  const { header, lines } = readCsv(text);
  const sampleCol = header.findIndex((name) => name === 'sample_id' || name === 'sampleid');
  const pearsonCol = header.indexOf('pearson');
  if (sampleCol < 0 || pearsonCol < 0) throw new Error('CSV header must include sample_id and pearson');
  const samples: RankedSample[] = [];
  for (const line of lines) {
    const values = splitCsvLine(line);
    const sampleId = parseInt(values[sampleCol], 10);
    const pearson = parseFloat(values[pearsonCol]);
    if (!Number.isNaN(sampleId) && Number.isFinite(pearson)) samples.push({ sampleId, pearson });
  }
  return samples;
}

/** Genes of the gene list (TSV: Chromosome, Begin, End, Orientation, Symbol) overlapping a region. */
export function parseGenes(text: string, chrId: string, startValue: number, endValue: number): Gene[] {
  const chromosome = chrId.replace('chr', '');
  const genes: Gene[] = [];
  for (const line of text.trim().split('\n').slice(1)) {
    const [geneChromosome, begin, end, orientation, symbol] = line.split('\t');
    const start = parseInt(begin, 10);
    const stop = parseInt(end, 10);
    if (geneChromosome === chromosome && start < endValue && stop > startValue) {
      genes.push({ symbol, start, end: stop, orientation });
    }
  }
  return genes;
}
