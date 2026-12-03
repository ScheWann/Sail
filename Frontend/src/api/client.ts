// Development calls the backend directly; production calls it under the deployment path
// (/sail/api/...), which Nginx strips before proxying.
const API_BASE_URL =
  import.meta.env.VITE_API_URL ||
  (import.meta.env.DEV ? "http://localhost:8000" : import.meta.env.BASE_URL.replace(/\/$/, ""));

type Region = {
  chrId: string;
  start_value: number;
  end_value: number;
};

type CellLineRegion = Region & { cell_line: string };

type QueryValue = string | number | boolean | number[];

function toQuery(params: Record<string, QueryValue>): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    for (const item of Array.isArray(value) ? value : [value]) {
      query.append(key, String(item));
    }
  }
  return query.toString();
}

async function request<T>(endpoint: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API_BASE_URL}${endpoint}`, init);
  if (!response.ok) {
    const error = await response.json().catch(() => null);
    throw new Error(typeof error?.detail === "string" ? error.detail : `HTTP ${response.status}`);
  }
  return response.json();
}

function postFile<T>(endpoint: string, file: Blob, filename: string): Promise<T> {
  const form = new FormData();
  form.append("file", file, filename);
  return request<T>(endpoint, { method: "POST", body: form });
}

/** POST as JSON, or as multipart/form-data when an uploaded distance matrix goes with it. */
function postAnalysis<T>(endpoint: string, body: object | undefined, distanceMatrix?: Blob | null): Promise<T> {
  if (distanceMatrix) {
    const form = new FormData();
    form.append("distance_matrix", distanceMatrix, "distance.npz");
    if (body) form.append("body", JSON.stringify(body));
    return request<T>(endpoint, { method: "POST", body: form });
  }
  return request<T>(endpoint, {
    method: "POST",
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
}

const apiClient = {
  /** Binned data of one region of an uploaded bigWig. */
  processTrackFile({ file, ...query }: Region & {
    track_name: string;
    resolution: number;
    file: Blob;
  }) {
    return postFile<BinnedTrackResponse>(`/api/tracks/process-file?${toQuery(query)}`, file, "track.bigWig");
  },

  /** Binned data of one region of a remote ENCODE bigWig; the backend reads only the blocks it needs. */
  processRemoteTrack(query: Region & {
    url: string;
    track_name: string;
    resolution: number;
  }) {
    return request<BinnedTrackResponse>(`/api/tracks/process-remote?${toQuery(query)}`);
  },

  /** ChromHMM bins CSV of one region of an uploaded bigBed. */
  processChromHMMFile({ file, ...query }: Region & { resolution: number; file: Blob }) {
    return postFile<{ csv: string }>(`/api/tracks/process-chromhmm?${toQuery(query)}`, file, "chromhmm.bigBed");
  },

  getSampleCorrelationRanking({ sample_ids, distanceMatrixBlob, ...query }: CellLineRegion & {
    sample_ids?: number[];
    distanceMatrixBlob?: Blob | null;
  }) {
    return postAnalysis<SampleCorrelationRankingResponse>(
      `/api/data/sample-correlation-ranking?${toQuery(query)}`,
      sample_ids?.length ? { sample_ids } : undefined,
      distanceMatrixBlob,
    );
  },

  enhancerPromoterAnalysis({ enhancer_bins, distanceMatrixBlob, ...query }: CellLineRegion & {
    enhancer_indices: number[];
    promoter_bead_indices: number[];
    resolution: number;
    regulation_threshold: number;
    enhancer_bins: EnhancerBin[];
    distanceMatrixBlob?: Blob | null;
  }) {
    return postAnalysis<EnhancerPromoterAnalysisResponse>(
      `/api/data/enhancer-promoter-analysis?${toQuery(query)}`,
      { enhancer_bins },
      distanceMatrixBlob,
    );
  },

  combinationStructureAnalysis({
    bead_ids,
    promoter_bead_indices,
    enhancer_indices,
    enhancer_bins,
    distanceMatrixBlob,
    ...query
  }: CellLineRegion & {
    resolution: number;
    regulation_threshold: number;
    bead_ids: number[];
    promoter_bead_indices: number[];
    enhancer_indices: number[];
    enhancer_bins: EnhancerBin[];
    distanceMatrixBlob?: Blob | null;
  }) {
    return postAnalysis<CombinationStructureAnalysisResponse>(
      `/api/data/combination-structure-analysis?${toQuery(query)}`,
      { bead_ids, promoter_bead_indices, enhancer_indices, enhancer_bins },
      distanceMatrixBlob,
    );
  },
};

export default apiClient;

export interface BinnedTrack {
  /** Mean signal per bin, as stored in the bigWig. */
  raw: number[];
  /** log2(raw + 1), min-max scaled to [0, 1]. */
  normalized: number[];
  num_bins: number;
}

export interface BinnedTrackResponse {
  track_name: string;
  chrId: string;
  start_value: number;
  end_value: number;
  bin_size: number;
  tracks: Record<string, BinnedTrack>;
}

export interface RankedSampleItem {
  rank: number;
  sample_id: number;
  pearson: number;
}

export interface SampleCorrelationRankingResponse {
  success: boolean;
  cell_line: string;
  chrId: string;
  start_value: number;
  end_value: number;
  sample_count: number;
  ranked_samples: RankedSampleItem[];
}

export interface EnhancerBin {
  start: number;
  end: number;
  center: number;
  length: number;
}

export interface BeadEnrichmentData {
  bead_id: number;
  /** Enrichment per combination size k, relative to the average enhancer. */
  enrichment: Record<string, number>;
  total_active_events: number;
  /** Most enriched size among those at least min_support structures support; null if none. */
  k_star: number | null;
  low_support: boolean;
  /** Beads along the chain between the promoter and the enhancer. */
  bead_separation: number;
  /** Share of structures in which the bead is within the threshold of the promoter. */
  contact_rate: number;
  /** The same share for any bead pair this far apart: what the chain alone explains. */
  expected_contact_rate: number;
  /** Contact fixed by chain connectivity; the enhancer is left out of every combination. */
  chain_bound: boolean;
}

export interface SignificantCombination {
  bead_ids: number[];
  count: number;
  k_category_total: number;
  proportion: number;
  global_percentage: number;
  k: number;
}

export interface EnhancerPromoterAnalysisResponse {
  beads: BeadEnrichmentData[];
  significant_combinations: SignificantCombination[];
  target_index: number;
  /** Absent when no selected enhancer could be tested. */
  total_samples?: number;
  min_support?: number;
}

export type SubtypeStabilityLabel = "stable" | "borderline" | "unstable" | "not_estimated";

export type NullModel = "unimodal" | "independent_contacts";

export interface CombinationStructureSubtype {
  subtype_id: number;
  sample_count: number;
  sample_indices: number[];
  /** Safe to render, but not a stable identifier: see medoid_tied_candidates. */
  medoid_sample_index: number;
  /** Members tying for medoid; above 1 the pick among them is arbitrary. */
  medoid_tied_candidates: number;
  /** Mean Jaccard overlap with the matching subtype under 80% subsampling. */
  stability: number | null;
  stability_label: SubtypeStabilityLabel;
}

export interface CombinationStructureClusterCandidate {
  k: number;
  silhouette: number;
}

export interface CombinationStructureClusterSelection {
  has_substructure: boolean;
  silhouette: number | null;
  /** Calibrated per combination against a structure-free null; null when none could be estimated. */
  silhouette_threshold: number | null;
  threshold_calibrated: boolean;
  threshold_source: "null_quantile" | "not_estimated";
  null_quantile: number;
  /** Per null model; the threshold is the stricter of the two. */
  null_quantiles: Partial<Record<NullModel, number | null>>;
  null_draws: Partial<Record<NullModel, number>>;
  null_cuts_found: Partial<Record<NullModel, number>>;
  min_subtype_size: number;
  candidates: CombinationStructureClusterCandidate[];
  stability_thresholds: { stable: number; borderline: number };
}

export interface CombinationStructureAnalysisResponse {
  success: boolean;
  message?: string;
  bead_ids: number[];
  sample_count: number;
  sample_indices?: number[];
  /** Mean and spread of each pairwise distance: n_ep enhancer-promoter distances, then enhancer-enhancer. */
  structure_features?: {
    n_ep: number;
    distance_mean: number[];
    distance_std: number[];
  };
  subtypes: CombinationStructureSubtype[];
  medoids: number[];
  outlier_sample_indices: number[];
  cluster_selection?: CombinationStructureClusterSelection;
  total_samples_in_dataset?: number;
}
