export interface DatasetParams {
  cellLine: string;
  chrId: string;
  startValue: number;
  endValue: number;
  sampleId: number;
}

/** Datasets bundled under public/Data, each opened on its most representative sample. */
export const EXAMPLE_DATASETS: DatasetParams[] = [
  { cellLine: 'Calu3', chrId: 'chr8', startValue: 127200000, endValue: 127750000, sampleId: 1422 },
  { cellLine: 'GM12878', chrId: 'chr8', startValue: 127200000, endValue: 127750000, sampleId: 4193 },
  { cellLine: 'Monocytes', chrId: 'chr8', startValue: 127200000, endValue: 127750000, sampleId: 2805 },
];

export const DEFAULT_EXAMPLE_DATA = EXAMPLE_DATASETS[0];

/** Tracks bundled with every example dataset, in display order. */
export const EXAMPLE_TRACK_NAMES = ['DNase', 'H3K27ac', 'H3K4me1', 'H3K4me3', 'H3K27me3', 'RNASeq'];

/** Regulation distance threshold τ of the examples: 80 + the bead diameter 34.292 nm. */
export const EXAMPLE_REGULATION_THRESHOLD = 114.292;

export const GENE_LIST_PATH = '/Data/gene_list.csv';

export function exampleLabel({ cellLine, chrId, startValue, endValue }: DatasetParams): string {
  return `${cellLine}-${chrId.replace(/^chr/, 'Chr')}-${startValue}-${endValue}`;
}

export function exampleDataPaths({ cellLine, chrId, startValue, endValue }: Omit<DatasetParams, 'sampleId'>) {
  const region = `${cellLine}_${chrId}_${startValue}_${endValue}`;
  return {
    position: `/Data/Example/${region}_original_position.csv`,
    hic: `/Data/Example/${region}_hic.csv`,
    rankedSamples: `/Data/Example/${cellLine}_pearson_ranked_samples.csv`,
    tracks: `/Data/Tracks/${region}_tracks_data.json`,
    chromHMM: `/Data/Tracks/${region}_all_chromhmm_bins.csv`,
  };
}
