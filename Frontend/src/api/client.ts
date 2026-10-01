// API Configuration
const API_BASE_URL = import.meta.env.VITE_API_URL ?? "http://localhost:8000";

// API Client
class ApiClient {
  private baseUrl: string;

  constructor(baseUrl: string = API_BASE_URL) {
    this.baseUrl = baseUrl;
  }

  private async request<T>(
    endpoint: string,
    options?: RequestInit,
  ): Promise<T> {
    const url = `${this.baseUrl}${endpoint}`;

    try {
      const response = await fetch(url, {
        ...options,
        headers: {
          "Content-Type": "application/json",
          ...options?.headers,
        },
      });

      if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }

      return await response.json();
    } catch (error) {
      console.error("API request failed:", error);
      throw error;
    }
  }

  // Health check
  async healthCheck() {
    return this.request("/api/health");
  }

  // Tracks endpoints
  async getTracksBinnedData(params: {
    cell_line: string;
    chrId: string;
    start_value: number;
    end_value: number;
    tracks: string[];
    normalize?: boolean;
  }) {
    const queryParams = new URLSearchParams({
      cell_line: params.cell_line,
      chrId: params.chrId,
      start_value: params.start_value.toString(),
      end_value: params.end_value.toString(),
    });

    // Add optional normalization parameters
    if (params.normalize !== undefined) {
      queryParams.append("normalize", params.normalize.toString());
    }

    // Add array parameters
    params.tracks.forEach((track) => {
      queryParams.append("tracks", track);
    });
    return this.request<TracksBinnedDataResponse>(
      `/api/tracks/binned-data?${queryParams}`,
    );
  }

  /**
   * Process an uploaded bigWig track file (e.g., from ENCODE, cached in IndexedDB).
   * Returns binned data for the given genomic region.
   * resolution: bin size in bp, must match bead (end_value - start_value).
   */
  async processTrackFile(params: {
    chrId: string;
    start_value: number;
    end_value: number;
    track_name: string;
    resolution?: number;
    normalize?: boolean;
    file: Blob;
  }) {
    const formData = new FormData();
    formData.append("file", params.file, "track.bigWig");
    const queryParams = new URLSearchParams({
      chrId: params.chrId,
      start_value: params.start_value.toString(),
      end_value: params.end_value.toString(),
      track_name: params.track_name,
      resolution: (params.resolution ?? 5000).toString(),
      normalize: (params.normalize ?? false).toString(),
    });
    const url = `${this.baseUrl}/api/tracks/process-file?${queryParams}`;
    const response = await fetch(url, {
      method: "POST",
      body: formData,
      headers: {}, // Let browser set Content-Type for FormData
    });
    if (!response.ok) {
      const err = await response.json().catch(() => ({ detail: response.statusText }));
      throw new Error(err.detail || `HTTP ${response.status}`);
    }
    return response.json();
  }

  /**
   * Binned data for one region of a remote ENCODE bigWig. The backend reads only the blocks it
   * needs over HTTP range requests (and caches the result), so nothing is downloaded here.
   */
  async processRemoteTrack(params: {
    url: string;
    chrId: string;
    start_value: number;
    end_value: number;
    track_name: string;
    resolution?: number;
    normalize?: boolean;
  }) {
    const queryParams = new URLSearchParams({
      url: params.url,
      chrId: params.chrId,
      start_value: params.start_value.toString(),
      end_value: params.end_value.toString(),
      track_name: params.track_name,
      resolution: (params.resolution ?? 5000).toString(),
      normalize: (params.normalize ?? false).toString(),
    });
    const response = await fetch(`${this.baseUrl}/api/tracks/process-remote?${queryParams}`);
    if (!response.ok) {
      const err = await response.json().catch(() => ({ detail: response.statusText }));
      throw new Error(err.detail || `HTTP ${response.status}`);
    }
    return response.json();
  }

  /**
   * Process an uploaded ChromHMM bigBed file and return bins CSV.
   */
  async processChromHMMFile(params: {
    chrId: string;
    start_value: number;
    end_value: number;
    resolution: number;
    file: Blob;
  }) {
    const formData = new FormData();
    formData.append("file", params.file, "chromhmm.bigBed");
    const queryParams = new URLSearchParams({
      chrId: params.chrId,
      start_value: params.start_value.toString(),
      end_value: params.end_value.toString(),
      resolution: params.resolution.toString(),
    });
    const url = `${this.baseUrl}/api/tracks/process-chromhmm?${queryParams}`;
    const response = await fetch(url, {
      method: "POST",
      body: formData,
      headers: {},
    });
    if (!response.ok) {
      const err = await response.json().catch(() => ({ detail: response.statusText }));
      throw new Error(err.detail || `HTTP ${response.status}`);
    }
    return response.json() as Promise<{ csv: string }>;
  }

  /**
   * Process a track file from URL (fallback when not in IndexedDB).
   */
  async processTrackUrl(params: {
    track_url: string;
    chrId: string;
    start_value: number;
    end_value: number;
    track_name: string;
    normalize?: boolean;
  }) {
    const queryParams = new URLSearchParams({
      track_url: params.track_url,
      chrId: params.chrId,
      start_value: params.start_value.toString(),
      end_value: params.end_value.toString(),
      track_name: params.track_name,
      normalize: (params.normalize ?? false).toString(),
    });
    return this.request<{ tracks: Record<string, { data: number[]; num_bins: number }> }>(
      `/api/tracks/process-url?${queryParams}`,
    );
  }

  // Data endpoints
  async getSampleData(params: {
    cell_line: string;
    chrId: string;
    start_value: number;
    end_value: number;
    sampleId: number;
  }) {
    const queryParams = new URLSearchParams({
      cell_line: params.cell_line,
      chrId: params.chrId,
      start_value: params.start_value.toString(),
      end_value: params.end_value.toString(),
      sampleId: params.sampleId.toString(),
    });
    return this.request<SampleDataResponse>(`/api/data/sample?${queryParams}`);
  }

  // Genes endpoints  
  async getGenesList(params: {
    chrId: string;
    start_value: number;
    end_value: number;
  }) {
    const queryParams = new URLSearchParams({
      chrId: params.chrId,
      start_value: params.start_value.toString(),
      end_value: params.end_value.toString(),
    });
    return this.request<GenesListResponse>(`/api/data/genes?${queryParams}`);
  }

  // Gene position mapping
  async getGenePosition(params: {
    cell_line: string;
    chrId: string;
    start_value: number;
    end_value: number;
    sampleId: number;
    gene_name: string;
    tss_mode: boolean;
    resolution?: number;
  }) {
    const queryParams = new URLSearchParams({
      cell_line: params.cell_line,
      chrId: params.chrId,
      start_value: params.start_value.toString(),
      end_value: params.end_value.toString(),
      sampleId: params.sampleId.toString(),
      gene_name: params.gene_name,
      tss_mode: params.tss_mode.toString(),
    });
    
    if (params.resolution) {
      queryParams.append("resolution", params.resolution.toString());
    }
    
    return this.request<GenePositionResponse>(`/api/data/gene-position?${queryParams}`);
  }

  // Enhancer endpoints
  async getEnhancerRegions(params: {
    cell_line: string;
    chrId: string;
    start_value: number;
    end_value: number;
  }) {
    const queryParams = new URLSearchParams({
      cell_line: params.cell_line,
      chrId: params.chrId,
      start_value: params.start_value.toString(),
      end_value: params.end_value.toString(),
    });
    return this.request<EnhancerRegionsResponse>(`/api/data/enhancer-regions?${queryParams}`);
  }

  async getEnhancerBinsDensity(params: {
    cell_line: string;
    chrId: string;
    start_value: number;
    end_value: number;
    resolution?: number;
  }) {
    const queryParams = new URLSearchParams({
      cell_line: params.cell_line,
      chrId: params.chrId,
      start_value: params.start_value.toString(),
      end_value: params.end_value.toString(),
    });
    
    if (params.resolution) {
      queryParams.append("resolution", params.resolution.toString());
    }
    
    return this.request<EnhancerBinsDensityResponse>(`/api/data/enhancer-bins-density?${queryParams}`);
  }

  async getSampleCorrelationRanking(params: {
    cell_line: string;
    chrId: string;
    start_value: number;
    end_value: number;
    sample_ids?: number[];
    distanceMatrixBlob?: Blob | null;
  }) {
    const queryParams = new URLSearchParams({
      cell_line: params.cell_line,
      chrId: params.chrId,
      start_value: params.start_value.toString(),
      end_value: params.end_value.toString(),
    });

    const endpoint = `/api/data/sample-correlation-ranking?${queryParams}`;
    const url = `${this.baseUrl}${endpoint}`;

    if (params.distanceMatrixBlob) {
      const formData = new FormData();
      formData.append("distance_matrix", params.distanceMatrixBlob, "distance.npz");
      if (params.sample_ids && params.sample_ids.length > 0) {
        formData.append("body", JSON.stringify({ sample_ids: params.sample_ids }));
      }
      const response = await fetch(url, {
        method: "POST",
        body: formData,
      });
      if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);
      return response.json() as Promise<SampleCorrelationRankingResponse>;
    }

    const body = params.sample_ids ? { sample_ids: params.sample_ids } : undefined;
    return this.request<SampleCorrelationRankingResponse>(endpoint, {
      method: "POST",
      body: body ? JSON.stringify(body) : undefined,
    });
  }

  async enhancerPromoterAnalysis(params: {
    cell_line: string;
    chrId: string;
    start_value: number;
    end_value: number;
    sampleId: number;
    enhancer_indices: number[];
    promoter_bead_indices: number[];
    resolution?: number;
    regulation_threshold?: number;
    enhancer_bins?: EnhancerBin[];
    distanceMatrixBlob?: Blob | null;
  }) {
    const queryParams = new URLSearchParams({
      cell_line: params.cell_line,
      chrId: params.chrId,
      start_value: params.start_value.toString(),
      end_value: params.end_value.toString(),
      sampleId: params.sampleId.toString(),
    });

    params.enhancer_indices.forEach((index) => {
      queryParams.append("enhancer_indices", index.toString());
    });

    params.promoter_bead_indices.forEach((index) => {
      queryParams.append("promoter_bead_indices", index.toString());
    });

    if (params.resolution) {
      queryParams.append("resolution", params.resolution.toString());
    }

    if (params.regulation_threshold) {
      queryParams.append("regulation_threshold", params.regulation_threshold.toString());
    }

    const endpoint = `/api/data/enhancer-promoter-analysis?${queryParams}`;
    const url = `${this.baseUrl}${endpoint}`;

    if (params.distanceMatrixBlob) {
      const formData = new FormData();
      formData.append("distance_matrix", params.distanceMatrixBlob, "distance.npz");
      if (params.enhancer_bins) {
        formData.append("body", JSON.stringify({ enhancer_bins: params.enhancer_bins }));
      }
      const response = await fetch(url, {
        method: "POST",
        body: formData,
      });
      if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);
      return response.json();
    }

    const body = params.enhancer_bins ? { enhancer_bins: params.enhancer_bins } : undefined;
    return this.request<EnhancerPromoterAnalysisResponse>(endpoint, {
      method: "POST",
      body: body ? JSON.stringify(body) : undefined,
    });
  }

  async combinationStructureAnalysis(params: {
    cell_line: string;
    chrId: string;
    start_value: number;
    end_value: number;
    bead_ids: number[];
    promoter_bead_indices: number[];
    enhancer_indices: number[];
    enhancer_bins?: EnhancerBin[];
    resolution?: number;
    regulation_threshold?: number;
    distanceMatrixBlob?: Blob | null;
  }) {
    const queryParams = new URLSearchParams({
      cell_line: params.cell_line,
      chrId: params.chrId,
      start_value: params.start_value.toString(),
      end_value: params.end_value.toString(),
    });
    if (params.resolution) {
      queryParams.append("resolution", params.resolution.toString());
    }
    if (params.regulation_threshold) {
      queryParams.append("regulation_threshold", params.regulation_threshold.toString());
    }
    const body = {
      bead_ids: params.bead_ids,
      promoter_bead_indices: params.promoter_bead_indices,
      enhancer_indices: params.enhancer_indices,
      ...(params.enhancer_bins ? { enhancer_bins: params.enhancer_bins } : {}),
    };
    const endpoint = `/api/data/combination-structure-analysis?${queryParams}`;
    const url = `${this.baseUrl}${endpoint}`;

    if (params.distanceMatrixBlob) {
      const formData = new FormData();
      formData.append("distance_matrix", params.distanceMatrixBlob, "distance.npz");
      formData.append("body", JSON.stringify(body));
      const response = await fetch(url, {
        method: "POST",
        body: formData,
      });
      if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);
      return response.json();
    }

    return this.request<CombinationStructureAnalysisResponse>(endpoint, {
      method: "POST",
      body: JSON.stringify(body),
    });
  }
}

// Types
export interface TrackData {
  filename?: string;
  num_bins?: number;
  data: number[];
  error?: string;
}

export interface TracksBinnedDataResponse {
  cell_line: string;
  chrId: string;
  start_value: number;
  end_value: number;
  bin_size: number;
  normalized: boolean;
  tracks: {
    [trackName: string]: TrackData;
  };
}

export interface SampleData {
  pid: number | string;
  cell_line: string;
  chrId: string;
  sampleId: number;
  start_value: number;
  end_value: number;
  x: number;
  y: number;
  z: number;
}

export interface SampleDataResponse {
  success: boolean;
  filename: string;
  sampleId: number;
  count: number;
  data: SampleData[];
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

export interface Gene {
  symbol: string;
  chromosome: string;
  start: number;
  end: number;
  orientation: string;
  length: number;
}

export interface GenesListResponse {
  success: boolean;
  chromosome: string;
  region: string;
  count: number;
  genes: Gene[];
}

export interface GenePosition {
  bin_idx: number;
  x: number;
  y: number;
  z: number;
  genomic_start: number;
  genomic_end: number;
}

export interface GenePositionResponse {
  success: boolean;
  gene_name: string;
  chromosome: string;
  tss_mode: boolean;
  gene_start: number;
  gene_end: number;
  orientation: string;
  bin_indices: number[];
  positions: GenePosition[];
  count: number;
  message?: string; 
}

// Enhancer types
export interface EnhancerRegion {
  chrom: string;
  start: number;
  end: number;
  state: string;
  rgb: string;
}

export interface EnhancerRegionsResponse {
  success: boolean;
  cell_line: string;
  chromosome: string;
  region: string;
  chromhmm_file: string;
  enhancer_count: number;
  enhancer_regions: EnhancerRegion[];
}

export interface EnhancerBin {
  start: number;
  end: number;
  center: number;
  length: number;
  /**
   * Beads the enhancer region covers. start/end/center are its representative bead; the
   * analysis measures the region. Absent for a bead added by hand, which is its own region.
   */
  beads?: number[];
}

export interface MergedRegion {
  start: number;
  end: number;
}

export interface EnhancerBinsDensityResponse {
  success: boolean;
  cell_line: string;
  chromosome: string;
  region: string;
  resolution: number;
  enhancer_regions_count: number;
  merged_regions: MergedRegion[];
  bins_density: EnhancerBin[];
  bins_count: number;
  message?: string;
}

export interface EnhancerPair {
  enhancer_index: number;
  enhancer_bead_index: number;
  promoter_bead_index: number;
  genomic_start: number;
  genomic_end: number;
  distance_threshold: number;
}

export interface BeadEnrichmentData {
  bead_id: number;
  enrichment: { [key: string]: number };
  total_active_events: number;
  /**
   * The combination size the enhancer is most enriched at, among the sizes that at least
   * min_support of its structures support. Null when no size has that support.
   */
  k_star?: number | null;
  /** No size has enough supporting structures: the enrichment is too noisy to assign a k. */
  low_support?: boolean;
  /** Beads of the enhancer region; bead_id is its representative, used to draw it. */
  region_beads?: number[];
  /** Positions along the chain between the promoter and the nearest bead of the region. */
  bead_separation?: number | null;
  /** Share of structures in which the region is within the threshold of the promoter. */
  contact_rate?: number | null;
  /** The same share for any region of this size this far apart: what the chain alone explains. */
  expected_contact_rate?: number | null;
  /**
   * A region of this size this far apart is within the threshold in every structure, so the
   * contact is fixed by chain connectivity. The enhancer is left out of all combinations.
   */
  chain_bound?: boolean;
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
  total_samples: number;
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
  /** How many members tie for medoid. Above 1 the pick among them is arbitrary. */
  medoid_tied_candidates?: number;
  /** Mean Jaccard overlap with the matching subtype under 80% subsampling. */
  stability?: number | null;
  stability_label?: SubtypeStabilityLabel;
}

export interface CombinationStructureClusterCandidate {
  k: number;
  silhouette: number;
}

export interface CombinationStructureClusterSelection {
  has_substructure: boolean;
  silhouette: number | null;
  /**
   * Calibrated per combination against a structure-free null, not a fixed constant. Null when
   * no null could be estimated; the combination is then reported as a single subtype.
   */
  silhouette_threshold: number | null;
  threshold_calibrated?: boolean;
  threshold_source?: "null_quantile" | "not_estimated";
  null_quantile?: number;
  /** Per null model; the threshold is the stricter of the two. */
  null_quantiles?: Partial<Record<NullModel, number | null>>;
  null_draws?: Partial<Record<NullModel, number>>;
  null_cuts_found?: Partial<Record<NullModel, number>>;
  min_subtype_size: number;
  candidates: CombinationStructureClusterCandidate[];
  stability_thresholds?: { stable: number; borderline: number };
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
  outlier_sample_indices?: number[];
  cluster_selection?: CombinationStructureClusterSelection;
  total_samples_in_dataset?: number;
}

// Export singleton instance
export const apiClient = new ApiClient();
export default apiClient;
