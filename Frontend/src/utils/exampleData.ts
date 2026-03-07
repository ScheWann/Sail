// Example data definitions - key is display name, value is sampleId
export const EXAMPLE_DATA_OPTIONS: Record<string, number> = {
  'Calu3-Chr8-127200000-127750000': 1422,
  'GM12878-Chr8-127200000-127750000': 4193,
  'Monocytes-Chr8-127200000-127750000': 2805,
};

export interface ExampleDataParams {
  cellLine: string;
  chrId: string;
  startValue: number;
  endValue: number;
  sampleId: number;
}

// Parse example data option string to extract parameters
export function parseExampleDataOption(option: string): ExampleDataParams | null {
  const parts = option.split('-');
  if (parts.length !== 4) {
    console.error('Invalid example data format:', option);
    return null;
  }
  return {
    cellLine: parts[0],
    chrId: parts[1].toLowerCase(), // Convert Chr8 to chr8
    startValue: parseInt(parts[2], 10),
    endValue: parseInt(parts[3], 10),
    sampleId: EXAMPLE_DATA_OPTIONS[option],
  };
}

const DEFAULT_OPTION_KEY = Object.keys(EXAMPLE_DATA_OPTIONS)[0];
export const DEFAULT_EXAMPLE_DATA: ExampleDataParams = parseExampleDataOption(DEFAULT_OPTION_KEY)!;

// Normalize cell line for file paths (monocytes->Monocytes; Calu3, GM12878 unchanged)
function cellLineForPath(s: string): string {
  if (s === 'monocytes') return 'Monocytes';
  if (s === 'Monocytes') return 'Monocytes';
  return s;
}

// Build file paths from parsed parameters
export function buildDataPaths(params: {
  cellLine: string;
  chrId: string;
  startValue: number;
  endValue: number;
}) {
  const { cellLine, chrId, startValue, endValue } = params;
  const pathName = cellLineForPath(cellLine);
  return {
    tracksPath: `/Data/Tracks/${pathName}_${chrId}_${startValue}_${endValue}_tracks_data.json`,
    chromHMMPath: `/Data/Tracks/${cellLine}_${chrId}_${startValue}_${endValue}_all_chromhmm_bins.csv`,
    positionPath: `/Data/Example/${cellLine}_${chrId}_${startValue}_${endValue}_original_position.csv`,
    hicPath: `/Data/Example/${pathName}_${chrId}_${startValue}_${endValue}_hic.csv`,
    genesPath: '/Data/gene_list.csv',
  };
}
