from fastapi import APIRouter, HTTPException, Query, Request, File, UploadFile
from pydantic import BaseModel
from pathlib import Path
import pandas as pd
import numpy as np
import scipy.sparse as sp
from scipy.cluster.hierarchy import linkage, fcluster
from scipy.spatial.distance import pdist, squareform
import pyBigWig
from .tracks import _state_regions
from typing import List, Dict, Any, Optional
from collections import Counter, defaultdict
import io
import json

router = APIRouter()
class EnhancerBinData(BaseModel):
    start: int
    end: int
    center: int
    length: int
    # The beads the enhancer region covers. start/end/center describe its representative
    # bead only; absent for a bead added by hand, which is its own region.
    beads: Optional[List[int]] = None

class EnhancerPromoterRequest(BaseModel):
    enhancer_bins: Optional[List[EnhancerBinData]] = None


class CombinationStructureRequest(BaseModel):
    """Request body for combination structure analysis (triggered by clicking a combination)."""
    bead_ids: List[int]  # The enhancer bead indices of the clicked combination
    promoter_bead_indices: List[int]
    enhancer_indices: List[int]
    enhancer_bins: Optional[List[EnhancerBinData]] = None  # Optional, for example data mode


class SampleCorrelationRequest(BaseModel):
    sample_ids: Optional[List[int]] = None

# Get the base directory
BASE_DIR = Path(__file__).resolve().parent.parent.parent.parent
DATA_DIR = BASE_DIR / "Data" / "Example"
TRACKS_DIR = BASE_DIR / "Data" / "Tracks"
GENE_LIST_FILE = BASE_DIR / "Data" / "gene_list.csv"

# An enhancer's enrichment at a combination size k is a ratio of proportions. Where only one or
# two structures put the enhancer in a combination of that size, those few decide the ratio, and
# the rare sizes are exactly where the ratio is largest. A size therefore counts for an
# enhancer only if at least this many structures support it. The validation notebook sweeps
# this value.
MIN_ENRICHMENT_SUPPORT = 10

@router.get("/sample")
async def get_sample_data(
    cell_line: str = Query(..., description="Cell line name (e.g., Calu3)"),
    chrId: str = Query(..., description="Chromosome ID (e.g., chr8)"),
    start_value: int = Query(..., description="Start position (e.g., 127200000)"),
    end_value: int = Query(..., description="End position (e.g., 127750000)"),
    sampleId: int = Query(..., description="Sample ID to filter the data")
):
    """
    Get sample data by matching cell line, chromosome, and position range.
    Returns data for the specified sampleId.
    """
    try:
        # Construct filename from parameters
        # Format: {cell_line}_{chrId}_{start_value}_{end_value}_original_position.csv
        filename = f"{cell_line}_{chrId}_{start_value}_{end_value}_original_position.csv"
        file_path = DATA_DIR / filename
        
        # Check if file exists
        if not file_path.exists():
            raise HTTPException(
                status_code=404, 
                detail=f"Data file not found: {filename}"
            )
        
        # Read CSV file
        df = pd.read_csv(file_path)
        
        sample_data = df[df['sampleid'] == sampleId]
        
        if sample_data.empty:
            raise HTTPException(
                status_code=404,
                detail=f"No data found for sampleId: {sampleId}"
            )
        
        columns_to_return = ['pid', 'cell_line', 'chrid', 'sampleid', 
                            'start_value', 'end_value', 'x', 'y', 'z']
        
        # Filter only existing columns
        available_columns = [col for col in columns_to_return if col in sample_data.columns]
        result_df = sample_data[available_columns]
        
        # Rename columns to camelCase for frontend
        result_df = result_df.rename(columns={
            'chrid': 'chrId',
            'sampleid': 'sampleId'
        })
        
        result_data = result_df.to_dict(orient='records')
        
        return {
            "success": True,
            "filename": filename,
            "sampleId": sampleId,
            "count": len(result_data),
            "data": result_data
        }
        
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/genes")
async def get_genes_list(
    chrId: str = Query(..., description="Chromosome ID (e.g., chr8)"),
    start_value: int = Query(..., description="Start position (e.g., 127200000)"),
    end_value: int = Query(..., description="End position (e.g., 127750000)")
):
    """
    Get list of genes that overlap with the specified genomic region.
    Returns genes whose positions intersect with the given chromosome region.
    """
    try:
        # Check if gene list file exists
        if not GENE_LIST_FILE.exists():
            raise HTTPException(
                status_code=404,
                detail="Gene list file not found"
            )
        
        # Read gene list CSV file
        df = pd.read_csv(GENE_LIST_FILE, sep="\t")
        
        # Convert chrId format (remove 'chr' prefix for matching)
        chr_number = chrId.replace('chr', '') if chrId.startswith('chr') else chrId
        
        # Filter by chromosome
        chr_filtered = df[df['Chromosome'].astype(str) == chr_number]
        
        if chr_filtered.empty:
            return {
                "success": True,
                "chromosome": chrId,
                "region": f"{start_value}-{end_value}",
                "count": 0,
                "genes": []
            }
        
        # Filter genes that overlap with the specified region
        # A gene overlaps if: gene_start <= region_end and gene_end >= region_start
        overlapping_genes = chr_filtered[
            (chr_filtered['Begin'] <= end_value) & 
            (chr_filtered['End'] >= start_value)
        ]
        
        # Prepare response data
        genes_list = []
        for _, gene in overlapping_genes.iterrows():
            genes_list.append({
                "symbol": str(gene['Symbol']),
                "chromosome": f"chr{gene['Chromosome']}",
                "start": int(gene['Begin']),
                "end": int(gene['End']),
                "orientation": str(gene['Orientation']),
                "length": int(gene['End']) - int(gene['Begin'])
            })
        
        # Sort by start position
        genes_list.sort(key=lambda x: x['start'])
        
        return {
            "success": True,
            "chromosome": chrId,
            "region": f"{start_value}-{end_value}",
            "count": len(genes_list),
            "genes": genes_list
        }
        
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/gene-position")
async def get_gene_position(
    cell_line: str = Query(..., description="Cell line name (e.g., Calu3)"),
    chrId: str = Query(..., description="Chromosome ID (e.g., chr8)"),
    start_value: int = Query(..., description="Start position (e.g., 127200000)"),
    end_value: int = Query(..., description="End position (e.g., 127750000)"),
    sampleId: int = Query(..., description="Sample ID to filter the data"),
    gene_name: str = Query(..., description="Gene symbol to locate"), 
    tss_mode: bool = Query(False, description="If true, only show TSS position; if false, show full gene region"),
    resolution: int = Query(5000, description="Genomic resolution in bp (default: 5000)")
):
    """
    Get bead indices that correspond to a specific gene's position.
    Based on the logic from gene_location.ipynb.
    """
    try:
        # 1. Load position data
        filename = f"{cell_line}_{chrId}_{start_value}_{end_value}_original_position.csv"
        file_path = DATA_DIR / filename
        
        if not file_path.exists():
            raise HTTPException(
                status_code=404,
                detail=f"Position data file not found: {filename}"
            )
        
        df_pos = pd.read_csv(file_path)
        
        # Filter by sample
        sample_data = df_pos[
            (df_pos["cell_line"] == cell_line) &
            (df_pos["chrid"] == chrId) &
            (df_pos["sampleid"] == sampleId)
        ][["start_value", "end_value", "x", "y", "z"]].copy()
        
        if sample_data.empty:
            raise HTTPException(
                status_code=404,
                detail=f"No position data found for sample {sampleId}"
            )
        
        # Sort by genomic position and add bin index
        sample_data = sample_data.sort_values("start_value").reset_index(drop=True)
        sample_data["bin_idx"] = sample_data.index
        
        # 2. Load gene annotation
        if not GENE_LIST_FILE.exists():
            raise HTTPException(
                status_code=404,
                detail="Gene list file not found"
            )
        
        df_gene = pd.read_csv(GENE_LIST_FILE, sep="\t")
        df_gene.columns = df_gene.columns.str.strip()
        
        # Convert chromosome format
        chr_clean = chrId.replace("chr", "")
        df_gene["Chromosome"] = df_gene["Chromosome"].astype(str)
        
        # Find the gene
        gene_row = df_gene[
            (df_gene["Chromosome"] == chr_clean) &
            (df_gene["Symbol"] == gene_name)
        ]
        
        if gene_row.empty:
            raise HTTPException(
                status_code=404,
                detail=f"Gene '{gene_name}' not found in chromosome {chrId}"
            )
        
        gene_row = gene_row.iloc[0]
        gene_begin = int(gene_row["Begin"])
        gene_end = int(gene_row["End"])
        orientation = str(gene_row["Orientation"])
        
        # 3. Calculate gene bin indices
        relative_begin = gene_begin - start_value
        relative_end = gene_end - start_value
        
        bin_start = int(np.floor(max(relative_begin, 0) / resolution))
        # For end position, use floor but ensure we extend to cover the full gene range
        bin_end = int(np.floor(max(relative_end, 0) / resolution)) + 1
        
        if tss_mode:
            # TSS mode: get only the TSS position
            if orientation == "plus":
                gene_bins = [bin_start]
            elif orientation == "minus":
                # For minus strand, TSS is at the end position
                tss_bin = int(np.floor(max(relative_end, 0) / resolution))
                gene_bins = [tss_bin]
            else:
                raise HTTPException(
                    status_code=400,
                    detail=f"Unknown gene orientation: {orientation}"
                )
        else:
            # Full gene mode: get all bins in gene region  
            gene_bins = list(range(bin_start, bin_end + 1))
        
        # Filter bins that exist in the data
        valid_bins = [int(b) for b in gene_bins if b in sample_data["bin_idx"].values]
        
        if len(valid_bins) == 0:
            return {
                "success": True,
                "gene_name": gene_name,
                "chromosome": chrId,
                "tss_mode": tss_mode,
                "gene_start": gene_begin,
                "gene_end": gene_end,
                "orientation": orientation,
                "bin_indices": [],
                "positions": [],
                "message": "Gene does not overlap with the selected genomic region"
            }
        
        # Get 3D positions for valid bins
        gene_positions = sample_data[sample_data["bin_idx"].isin(valid_bins)]
        
        positions_list = []
        for _, pos in gene_positions.iterrows():
            positions_list.append({
                "bin_idx": int(pos["bin_idx"]),
                "x": float(pos["x"]),
                "y": float(pos["y"]),
                "z": float(pos["z"]),
                "genomic_start": int(pos["start_value"]),
                "genomic_end": int(pos["end_value"])
            })
        
        return {
            "success": True,
            "gene_name": str(gene_name),
            "chromosome": str(chrId),
            "tss_mode": bool(tss_mode),
            "gene_start": int(gene_begin),
            "gene_end": int(gene_end),
            "orientation": str(orientation),
            "bin_indices": valid_bins,
            "positions": positions_list,
            "count": int(len(valid_bins))
        }
        
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/enhancer-regions")
async def get_enhancer_regions(
    cell_line: str = Query(..., description="Cell line name (e.g., Calu3)"),
    chrId: str = Query(..., description="Chromosome ID (e.g., chr8)"),
    start_value: int = Query(..., description="Start position (e.g., 127200000)"),
    end_value: int = Query(..., description="End position (e.g., 127750000)")
):
    """
    Extract enhancer regions from ChromHMM BigBed data.
    Based on the logic from enhancer_process.ipynb.
    """
    try:
        # Constants from notebook (matching notebook values)
        ENHANCER_RGB = ["255,223,0"]  # RGB color for enhancer states
        
        # Find ChromHMM bigBed file
        pattern = f"{cell_line}_ChromHMM_"
        matching_files = [
            f for f in TRACKS_DIR.iterdir() 
            if f.is_file() and f.name.startswith(pattern) and f.suffix == '.bigBed'
        ]
        
        if not matching_files:
            raise HTTPException(
                status_code=404,
                detail=f"ChromHMM file not found for {cell_line}"
            )
        
        chromhmm_file = str(matching_files[0])
        
        # Query enhancers using pyBigWig
        bb = pyBigWig.open(chromhmm_file)
        
        if chrId not in bb.chroms():
            bb.close()
            raise HTTPException(
                status_code=404,
                detail=f"Chromosome {chrId} not found in ChromHMM file"
            )
        
        intervals = bb.entries(chrId, start_value, end_value)
        results = []
        
        if intervals:
            for iv in intervals:
                if len(iv) == 3:
                    s, e, name = iv
                else:
                    s, e = iv
                    name = None
                
                if name:
                    fields = name.split("\t")
                    rgb = fields[5] if len(fields) >= 6 else None
                    state = fields[0] if len(fields) >= 1 else None
                    
                    if rgb in ENHANCER_RGB:
                        results.append({
                            "chrom": chrId,
                            "start": int(s),
                            "end": int(e),
                            "state": str(state),
                            "rgb": str(rgb)
                        })
        
        bb.close()
        
        return {
            "success": True,
            "cell_line": cell_line,
            "chromosome": chrId,
            "region": f"{start_value}-{end_value}",
            "chromhmm_file": matching_files[0].name,
            "enhancer_count": len(results),
            "enhancer_regions": results
        }
        
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/enhancer-bins-density")
async def get_enhancer_bins_density(
    cell_line: str = Query(..., description="Cell line name (e.g., Calu3)"),
    chrId: str = Query(..., description="Chromosome ID (e.g., chr8)"),
    start_value: int = Query(..., description="Start position (e.g., 127200000)"),
    end_value: int = Query(..., description="End position (e.g., 127750000)"),
    resolution: int = Query(5000, description="Genomic resolution in bp (default: 5000)")
):
    """
    The enhancer regions of the ChromHMM annotation on the beads: for each, its representative
    bead (start, end, center) and the beads it covers (beads).
    """
    try:
        # First get enhancer regions
        enhancer_response = await get_enhancer_regions(cell_line, chrId, start_value, end_value)
        potential_enhs = enhancer_response["enhancer_regions"]
        
        if not potential_enhs:
            return {
                "success": True,
                "cell_line": cell_line,
                "chromosome": chrId,
                "region": f"{start_value}-{end_value}",
                "resolution": resolution,
                "merged_regions": [],
                "bins_density": [],
                "message": "No enhancer regions found"
            }
        
        # One region per run of beads carrying the enhancer state; the same rule as for
        # every other state.
        regions = _state_regions(potential_enhs, start_value, end_value, resolution)

        # Convert bins to the format expected by frontend
        bins_density = []
        for region in regions:
            start_pos, end_pos = region["bin_start"], region["bin_end"]
            bins_density.append({
                "start": int(start_pos),
                "end": int(end_pos),
                "center": int((start_pos + end_pos) / 2),
                "length": int(end_pos - start_pos),
                "beads": [int(b) for b in region["beads"]],
            })

        return {
            "success": True,
            "cell_line": cell_line,
            "chromosome": chrId,
            "region": f"{start_value}-{end_value}",
            "resolution": resolution,
            "enhancer_regions_count": len(potential_enhs),
            "merged_regions": [
                {"start": int(start_value + r["beads"][0] * resolution),
                 "end": int(start_value + (r["beads"][-1] + 1) * resolution)}
                for r in regions
            ],
            "bins_density": bins_density,
            "bins_count": len(bins_density)
        }

    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


def _load_distance_matrix(distance_data: np.lib.npyio.NpzFile) -> pd.DataFrame:
    """Load distance DataFrame from npz data (from file path or bytes)."""
    matrix = sp.csr_matrix((distance_data["data"], distance_data["indices"], distance_data["indptr"]),
                          shape=distance_data["shape"])
    return pd.DataFrame(matrix.toarray())


def _pair_columns(n_beads: int) -> Dict[tuple, int]:
    """Column of every bead pair (i < j) in the condensed distance matrix."""
    columns, col = {}, 0
    for i in range(n_beads):
        for j in range(i + 1, n_beads):
            columns[(i, j)] = col
            col += 1
    return columns


def _region_distance(distances: np.ndarray, pair_to_col: Dict[tuple, int],
                     beads_a: List[int], beads_b: List[int]) -> np.ndarray:
    """
    Per structure, the smallest distance between any bead of one region and any bead of the
    other.

    An enhancer is a genomic region and can span several beads; it is close to something
    when any part of it is. Its representative bead is where it is drawn, not what is
    measured: measuring only that bead misses every contact made by the rest of the region.
    """
    cols = [pair_to_col[(min(a, b), max(a, b))] for a in beads_a for b in beads_b if a != b]
    if len(cols) < len(beads_a) * len(beads_b):
        return np.zeros(distances.shape[0])  # the two regions share a bead
    return distances[:, cols].min(axis=1)


def _expected_contact_rate(distances: np.ndarray, pair_to_col: Dict[tuple, int], n_beads: int,
                           offsets: List[int], threshold: float) -> float:
    """
    How often a region of this shape, this far along the chain from a bead, is within the
    threshold of that bead - over every position of the region where it fits and every
    structure. offsets are the region's beads relative to the anchor bead.

    This is the baseline an enhancer's own contact rate is read against. Beads close along
    the chain are close in space whatever the fold, and a region of several beads has
    several chances to be close, so neither says anything about the fold by itself; the
    baseline is the contact rate that genomic position and size alone explain.
    """
    lowest, highest = min(min(offsets), 0), max(max(offsets), 0)
    hits = cases = 0
    for anchor in range(-lowest, n_beads - highest):
        close = _region_distance(distances, pair_to_col, [anchor],
                                 [anchor + o for o in offsets]) <= threshold
        hits += int(close.sum())
        cases += close.size
    return hits / cases if cases else 0.0


def _enhancer_candidates(selected_bins: List[Dict[str, Any]], start_value: int, resolution: int,
                         n_beads: int, target_index: int, distances: np.ndarray,
                         pair_to_col: Dict[tuple, int], threshold: float) -> List[Dict[str, Any]]:
    """
    The selected enhancers as they enter the analysis, one entry per bin that has a bead
    other than the promoter's:

    - idx: position among the selected bins;
    - bead_index: the representative bead, used to name and draw the enhancer;
    - beads: the beads the enhancer covers, used to measure it (the representative alone
      when the bin carries no region, as for a bead added by hand);
    - ep: per structure, the distance from the promoter to the nearest bead of the region;
    - contact_rate and expected_contact_rate: how often it is within the threshold, and how
      often a region of its size at its genomic separation is, see _expected_contact_rate;
    - chain_bound: the expected rate is 1, i.e. chain connectivity alone puts a region like
      this within the threshold in every structure. The contact is then a property of the
      polymer model and not of the fold, and the enhancer is left out of the proximity
      test: it would otherwise be a member of every combination.
    """
    expected_for: Dict[tuple, float] = {}
    candidates = []
    for idx, bin_data in enumerate(selected_bins):
        bead_index = int((bin_data["center"] - start_value) // resolution)
        beads = sorted({int(b) for b in (bin_data.get("beads") or [bead_index])
                        if 0 <= int(b) < n_beads and int(b) != target_index})
        if not beads:
            continue
        ep = _region_distance(distances, pair_to_col, [target_index], beads)
        offsets = tuple(b - target_index for b in beads)
        if offsets not in expected_for:
            expected_for[offsets] = _expected_contact_rate(
                distances, pair_to_col, n_beads, list(offsets), threshold)
        expected = expected_for[offsets]
        candidates.append({
            "idx": idx,
            "bead_index": bead_index,
            "beads": beads,
            "ep": ep,
            "separation": min(abs(o) for o in offsets),
            "contact_rate": float((ep <= threshold).mean()),
            "expected_contact_rate": expected,
            "chain_bound": bool(expected >= 1.0),
        })
    return candidates



def _size_enrichment(proximal: np.ndarray) -> Dict[str, Any]:
    """
    For each enhancer, how its contacts are distributed over the number k of enhancers in
    contact at the same time, relative to the average enhancer.

    proximal has one row per structure and one column per enhancer. Returns

    - sizes: the values of k that occur;
    - counts[e, j]: structures in which enhancer e is in contact and k == sizes[j];
    - support[e]: structures in which e is in contact at all;
    - baseline[j]: the share of k == sizes[j], averaged over the enhancers that are in
      contact at least once. One that never is has no distribution over k; counting it as
      zero would lower the baseline and inflate every enrichment by the same factor;
    - enrichment[e, j]: e's own share of k == sizes[j] divided by the baseline.
    """
    k_per_structure = proximal.sum(axis=1)
    sizes = sorted(int(k) for k in np.unique(k_per_structure) if k > 0)
    counts = np.array([[int((proximal[:, e] & (k_per_structure == k)).sum()) for k in sizes]
                       for e in range(proximal.shape[1])], dtype=float).reshape(proximal.shape[1], len(sizes))
    support = counts.sum(axis=1)
    proportions = np.divide(counts, support[:, None], out=np.zeros_like(counts),
                            where=support[:, None] > 0)
    contacting = support > 0
    baseline = proportions[contacting].mean(axis=0) if contacting.any() else np.zeros(len(sizes))
    enrichment = np.divide(proportions, baseline[None, :], out=np.zeros_like(proportions),
                           where=baseline[None, :] > 0)
    return {"sizes": sizes, "counts": counts, "support": support, "baseline": baseline,
            "enrichment": enrichment, "k_per_structure": k_per_structure}


def _most_enriched_sizes(sizes: Dict[str, Any], min_support: int) -> List[Optional[int]]:
    """
    Per enhancer, the combination size k at which it is most enriched, taken over the sizes
    that at least min_support of its structures support; None if no size has that support.

    Without the floor the answer is unstable: the rarest sizes have the smallest baseline, so
    one structure is enough to give an enhancer its largest enrichment there.
    """
    result = []
    for counts, enrichment in zip(sizes["counts"], sizes["enrichment"]):
        supported = [j for j in range(len(sizes["sizes"])) if counts[j] >= min_support]
        result.append(sizes["sizes"][max(supported, key=lambda j: enrichment[j])]
                      if supported else None)
    return result


def _rank_samples_by_pearson(distance_df: pd.DataFrame, sample_ids: Optional[List[int]] = None) -> List[Dict[str, Any]]:
    """Compute Pearson(sample_vector, avg_vector) and return sorted ranking."""
    matrix = distance_df.to_numpy(dtype=np.float64, copy=False)
    if matrix.ndim != 2:
        raise HTTPException(status_code=400, detail=f"Distance matrix must be 2D, got shape={matrix.shape}")
    n_samples, n_features = matrix.shape
    if n_samples < 2 or n_features < 2:
        raise HTTPException(
            status_code=400,
            detail=f"Distance matrix too small for correlation: shape={matrix.shape}"
        )

    avg_vector = matrix.mean(axis=0)
    avg_centered = avg_vector - avg_vector.mean()
    avg_std = avg_centered.std()
    if avg_std == 0:
        raise HTTPException(status_code=400, detail="Average distance vector has zero variance.")

    centered = matrix - matrix.mean(axis=1, keepdims=True)
    row_std = centered.std(axis=1)
    with np.errstate(divide="ignore", invalid="ignore"):
        pearson_scores = (centered * avg_centered).mean(axis=1) / (row_std * avg_std)
    pearson_scores = np.nan_to_num(pearson_scores, nan=0.0, posinf=0.0, neginf=0.0)

    if sample_ids and len(sample_ids) == n_samples:
        ids = np.asarray(sample_ids, dtype=np.int64)
    else:
        ids = np.arange(n_samples, dtype=np.int64)

    order = np.argsort(-pearson_scores)
    ranked: List[Dict[str, Any]] = []
    for rank, idx in enumerate(order, start=1):
        ranked.append({
            "rank": int(rank),
            "sample_id": int(ids[idx]),
            "pearson": float(pearson_scores[idx]),
        })
    return ranked


@router.post("/sample-correlation-ranking")
async def sample_correlation_ranking(
    request: Request,
    cell_line: str = Query(..., description="Cell line name (e.g., Calu3)"),
    chrId: str = Query(..., description="Chromosome ID (e.g., chr8)"),
    start_value: int = Query(..., description="Start position (e.g., 127200000)"),
    end_value: int = Query(..., description="End position (e.g., 127750000)"),
):
    """
    Compute sample ranking by Pearson(sample distance vector, average distance vector).

    Upload mode:
    - Send multipart/form-data with distance_matrix (.npz sparse matrix) and optional body JSON: {"sample_ids":[...]}

    Example mode:
    - If distance_matrix is not provided, load {cell_line}_{chrId}_{start_value}_{end_value}_converted_distance.npz from Data/Example.
    """
    try:
        request_body: Optional[SampleCorrelationRequest] = None
        content_type = request.headers.get("content-type", "")

        if "multipart/form-data" in content_type:
            form = await request.form()
            distance_file = form.get("distance_matrix")
            if distance_file and hasattr(distance_file, "read"):
                content = await distance_file.read()
                distance_data = np.load(io.BytesIO(content))
                distance_df = _load_distance_matrix(distance_data)
            else:
                distance_df = None
            body_str = form.get("body")
            if body_str:
                request_body = SampleCorrelationRequest(**json.loads(body_str))
        else:
            body_bytes = await request.body()
            if body_bytes:
                request_body = SampleCorrelationRequest(**json.loads(body_bytes))
            distance_df = None

        if distance_df is None:
            distance_filename = f"{cell_line}_{chrId}_{start_value}_{end_value}_converted_distance.npz"
            distance_file_path = DATA_DIR / distance_filename
            if not distance_file_path.exists():
                raise HTTPException(
                    status_code=404,
                    detail=f"Distance data file not found: {distance_filename}. For upload mode, please provide distance_matrix in the request."
                )
            distance_data = np.load(distance_file_path)
            distance_df = _load_distance_matrix(distance_data)

        ranked = _rank_samples_by_pearson(
            distance_df=distance_df,
            sample_ids=request_body.sample_ids if request_body else None,
        )
        return {
            "success": True,
            "cell_line": cell_line,
            "chrId": chrId,
            "start_value": start_value,
            "end_value": end_value,
            "sample_count": len(ranked),
            "ranked_samples": ranked,
        }
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/enhancer-promoter-analysis")
async def enhancer_promoter_analysis(
    request: Request,
    cell_line: str = Query(..., description="Cell line name (e.g., Calu3)"),
    chrId: str = Query(..., description="Chromosome ID (e.g., chr8)"),
    start_value: int = Query(..., description="Start position (e.g., 127200000)"),
    end_value: int = Query(..., description="End position (e.g., 127750000)"),
    sampleId: int = Query(..., description="Sample ID to filter the data"),
    enhancer_indices: List[int] = Query(..., description="List of selected enhancer indices"),
    promoter_bead_indices: List[int] = Query(..., description="List of promoter bead indices"),
    resolution: int = Query(5000, description="Genomic resolution in bp (default: 5000)"),
    regulation_threshold: float = Query(114.292, description="Distance threshold for regulation (default: 114.292)"),
    min_support: int = Query(MIN_ENRICHMENT_SUPPORT, ge=1, description="Minimum number of structures that must put an enhancer in a combination of size k for its enrichment at that k to count (default: 10)"),
):
    """
    Perform enhancer-promoter analysis including enrichment calculation and combination analysis.
    Based on the logic from enhancer_process.ipynb.
    
    If enhancer_bins is provided in the request body, it will be used directly.
    Otherwise, the endpoint will try to fetch enhancer bins from the backend data.
    For upload mode: send multipart/form-data with distance_matrix (npz file) and body (JSON with enhancer_bins).
    """
    try:
        # Parse request body and optional distance matrix based on content-type
        request_body: Optional[EnhancerPromoterRequest] = None
        content_type = request.headers.get("content-type", "")

        if "multipart/form-data" in content_type:
            form = await request.form()
            distance_file = form.get("distance_matrix")
            if distance_file and hasattr(distance_file, "read"):
                content = await distance_file.read()
                distance_data = np.load(io.BytesIO(content))
                distance_df = _load_distance_matrix(distance_data)
            else:
                distance_df = None
            body_str = form.get("body")
            if body_str:
                request_body = EnhancerPromoterRequest(**json.loads(body_str))
        else:
            body_bytes = await request.body()
            if body_bytes:
                request_body = EnhancerPromoterRequest(**json.loads(body_bytes))
            distance_df = None

        # Load distance data from disk if not provided in request
        if distance_df is None:
            distance_filename = f"{cell_line}_{chrId}_{start_value}_{end_value}_converted_distance.npz"
            distance_file_path = DATA_DIR / distance_filename

            if not distance_file_path.exists():
                raise HTTPException(
                    status_code=404,
                    detail=f"Distance data file not found: {distance_filename}. For upload mode, please provide distance_matrix in the request."
                )

            distance_data = np.load(distance_file_path)
            distance_df = _load_distance_matrix(distance_data)
        
        # Get enhancer bins - either from request body or from backend
        all_bins_density = None
        if request_body and request_body.enhancer_bins:
            # Use enhancer bins from request body (example data mode)
            all_bins_density = [bin.model_dump() for bin in request_body.enhancer_bins]
        else:
            # Try to fetch from backend (normal mode)
            try:
                bins_response = await get_enhancer_bins_density(cell_line, chrId, start_value, end_value, resolution)
                all_bins_density = bins_response["bins_density"]
            except HTTPException:
                # If backend data not found, return error
                raise HTTPException(
                    status_code=400,
                    detail="Enhancer bins data not provided and not found on server. Please provide enhancer_bins in request body."
                )
        
        if not all_bins_density or not enhancer_indices:
            return {
                "success": True,
                "message": "No enhancer data or indices provided",
                "enrichment_data": {},
                "percentage_data": {},
                "enhancer_pairs": [],
                "significant_combinations": []
            }
        
        # Filter selected enhancer bins
        selected_enhancer_bins = [all_bins_density[i] for i in enhancer_indices if i < len(all_bins_density)]
        
        if not selected_enhancer_bins:
            raise HTTPException(
                status_code=400,
                detail="Invalid enhancer indices provided"
            )
        
        # Calculate genomic parameters
        n_beads = int((end_value - start_value) // resolution)
        target_index = (int(promoter_bead_indices[0]) if promoter_bead_indices
                        else int((127735000 - start_value) // resolution))
        distances = distance_df.to_numpy()
        total_samples = distances.shape[0]

        candidates = _enhancer_candidates(
            selected_enhancer_bins, start_value, resolution, n_beads, target_index,
            distances, _pair_columns(n_beads), regulation_threshold)

        if not candidates:
            return {
                "beads": [],
                "significant_combinations": [],
                "target_index": target_index
            }

        # Chain-bound enhancers are reported but not tested: they would join every combination.
        tested = [c for c in candidates if not c["chain_bound"]]
        # One row per structure, one column per tested enhancer
        proximal = (np.column_stack([c["ep"] for c in tested]) <= regulation_threshold
                    if tested else np.zeros((total_samples, 0), dtype=bool))
        # How each enhancer's contacts are distributed over the number of enhancers in
        # contact at the same time, relative to the average enhancer
        sizes = _size_enrichment(proximal)
        k_per_structure = sizes["k_per_structure"]
        category_counter = Counter(int(k) for k in k_per_structure if k > 0)
        column_of = {c["idx"]: col for col, c in enumerate(tested)}
        k_star = _most_enriched_sizes(sizes, min_support)

        # A structure's combination is the exact set of tested enhancers in contact
        combination_counter = Counter(
            tuple(int(i) for i in np.flatnonzero(row)) for row in proximal[k_per_structure > 0])

        beads_data = []
        for c in candidates:
            col = column_of.get(c["idx"])  # None for a chain-bound enhancer, which is not tested
            total_active_events = 0 if col is None else int(sizes["support"][col])
            beads_data.append({
                "bead_id": c["bead_index"],
                "enrichment": ({} if col is None else
                               {str(k): float(v) for k, v in zip(sizes["sizes"], sizes["enrichment"][col])}),
                "total_active_events": int(total_active_events),
                # The size the enhancer is most enriched at, among the sizes that enough of its
                # structures support; None, and low_support, when no size has that support.
                "k_star": None if col is None else k_star[col],
                "low_support": bool(col is None or k_star[col] is None),
                # The beads the enhancer covers; its distance to the promoter is the
                # smallest over them. bead_id is only where it is drawn.
                "region_beads": c["beads"],
                # Contact rate over all structures, and the rate a region of this size this
                # far along the chain reaches on average: the part the chain alone explains.
                "bead_separation": c["separation"],
                "contact_rate": c["contact_rate"],
                "expected_contact_rate": c["expected_contact_rate"],
                "chain_bound": c["chain_bound"],
            })

        significant_combinations_data = []
        for combo, count in combination_counter.items():
            k = len(combo)
            k_category_total = category_counter.get(k, 0)
            significant_combinations_data.append({
                "bead_ids": [tested[i]["bead_index"] for i in combo],
                "count": int(count),
                "k_category_total": k_category_total,
                "proportion": float(count / k_category_total) if k_category_total > 0 else 0.0,
                "global_percentage": float(count / total_samples * 100) if total_samples > 0 else 0.0,
                "k": int(k)
            })

        # Sort by k first, then by global_percentage descending within each k
        significant_combinations_data.sort(key=lambda x: (x["k"], -x["global_percentage"]))
        
        return {
            "beads": beads_data,
            "significant_combinations": significant_combinations_data,
            "target_index": target_index,
            "total_samples": total_samples,
            "min_support": min_support
        }
        
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


# Subtype selection for combination structure analysis
MIN_SAMPLES_FOR_CLUSTERING = 10
MIN_SUBTYPE_FRACTION = 0.05  # a subtype must hold at least this share of the samples
# Tukey's (1977) "far out" fence. The validation notebook sweeps this multiplier.
OUTLIER_FENCE_IQR = 3.0

NULL_QUANTILE = 95.0  # a cut must beat this percentile of what the null reaches
# Fixed counts, with a fixed seed, so a combination gets the same threshold and the same
# stability on every machine.
NULL_DRAWS = 200
# Share of the draws of a null that must yield an admissible cut before a quantile is placed
# on it. A share, not a count, so that whether a null can be estimated does not depend on
# how many draws were made.
NULL_MIN_CUT_SHARE = 0.1
STABILITY_RESAMPLES = 100
STABILITY_FRACTION = 0.8
STABILITY_STABLE, STABILITY_BORDERLINE = 0.75, 0.60  # Hennig (2007) reading of the Jaccard
# The threshold when no null can be estimated: no cut is accepted and the combination is
# reported as a single subtype. A fixed cut-off is not a substitute, because structure-free
# data reaches a silhouette of 0.17 to 0.69 under this same search, depending on the
# combination.
NO_THRESHOLD = float("inf")
CALIBRATION_SEED = 20260917
_CALIBRATION_CACHE: Dict[Any, Dict[str, Any]] = {}
_CALIBRATION_CACHE_LIMIT = 256


def _pairwise_features(ep: np.ndarray, ee: np.ndarray) -> np.ndarray:
    """
    The geometry of one combination, for a whole block of samples at once: every
    enhancer-promoter distance followed by every enhancer-enhancer distance.

    Samples of one combination share the same enhancer set, so the columns line up and each
    one keeps its identity - which enhancer is close to the promoter, and which pair of
    enhancers is close to each other. A summary of the distances (min, mean, quantiles)
    would not: "A close, B far" and "A far, B close" have the same order statistics.
    Shared by the endpoint and by the permutation null below, so the null cannot drift away
    from the features it is meant to be a null for.
    """
    return np.hstack([ep, ee])


def _standardize(features: np.ndarray) -> np.ndarray:
    spread = features.std(axis=0)
    return (features - features.mean(axis=0)) / np.where(spread < 1e-10, 1.0, spread)


def _block_weights(features: np.ndarray, n_ep: int) -> np.ndarray:
    """
    Column weights that give the enhancer-promoter block and the enhancer-enhancer block the
    same total weight.

    With k enhancers there are k EP columns and k(k-1)/2 EE columns, so unweighted columns
    would let the EE block dominate as k grows and the balance between the two would depend
    on the size of the combination. A column that is constant across the samples (a bead
    held at a fixed distance from the promoter, say) carries no information and gets no
    weight.
    """
    live = features.std(axis=0) >= 1e-10
    weights = np.zeros(features.shape[1])
    for block in (slice(0, n_ep), slice(n_ep, features.shape[1])):
        count = int(live[block].sum())
        if count:
            weights[block] = live[block] / np.sqrt(count)
    return weights


def _structure_distance(features: np.ndarray, n_ep: int) -> np.ndarray:
    """
    Euclidean distance on standardized, block-weighted features, scaled so the largest
    distance is 1. n_ep is the number of leading enhancer-promoter columns.
    """
    embedded = _standardize(features) * _block_weights(features, n_ep)
    dist = squareform(pdist(embedded, "euclidean"))
    largest = dist.max()
    return dist / (largest if largest > 1e-10 else 1.0)


def _silhouette_samples(dist: np.ndarray, labels: np.ndarray) -> np.ndarray:
    """Per-sample silhouette width from a precomputed distance matrix (singletons score 0)."""
    n = len(labels)
    unique_labels, own, sizes = np.unique(labels, return_inverse=True, return_counts=True)
    rows = np.arange(n)
    membership = np.zeros((n, len(unique_labels)))
    membership[rows, own] = 1.0
    cluster_sums = dist @ membership
    own_sizes = sizes[own]
    a = cluster_sums[rows, own] / np.maximum(own_sizes - 1, 1)
    other_means = cluster_sums / sizes
    other_means[rows, own] = np.inf
    b = other_means.min(axis=1)
    denom = np.maximum(a, b)
    s = np.zeros(n)
    np.divide(b - a, denom, out=s, where=(denom > 0) & (own_sizes > 1))
    return s


def _flag_outliers(dist: np.ndarray, min_subtype_size: int) -> np.ndarray:
    """
    Samples whose (m-1)-th nearest neighbour lies beyond Tukey's far-out fence (Q3 + 3*IQR).

    A subtype of m samples gives each member m-1 companions, so the (m-1)-th neighbour is
    the farthest sample a member of the smallest admissible subtype has to reach. Each row
    of dist holds the sample itself at distance 0, which is rank 0 of the partition, so
    rank m-1 is the (m-1)-th neighbour other than the sample.
    """
    neighbour_rank = min(min_subtype_size - 1, dist.shape[0] - 1)
    knn_dist = np.partition(dist, neighbour_rank, axis=1)[:, neighbour_rank]
    q1, q3 = np.percentile(knn_dist, [25, 75])
    return knn_dist > q3 + OUTLIER_FENCE_IQR * (q3 - q1)


def _best_cut(dist: np.ndarray, min_subtype_size: int) -> Optional[tuple]:
    """
    Highest-silhouette cut keeping every group at min_subtype_size or above.

    Cuts from one tree are nested, so once a group is too small every finer cut is too and
    the search stops there. Returns (labels, silhouette, candidates), or None if no cut is
    admissible.
    """
    n = dist.shape[0]
    if n < 2 * min_subtype_size or dist.max() <= 0:
        return None
    linkage_matrix = linkage(squareform(dist, checks=False), method="average")
    candidates = []
    for k in range(2, n // min_subtype_size + 1):
        cut = fcluster(linkage_matrix, t=k, criterion="maxclust")
        cut_labels, cut_sizes = np.unique(cut, return_counts=True)
        if len(cut_labels) != k:
            continue  # tied merge heights: same partition as a smaller k
        if cut_sizes.min() < min_subtype_size:
            break
        candidates.append((k, float(_silhouette_samples(dist, cut).mean()), cut))
    if not candidates:
        return None
    best = max(candidates, key=lambda c: c[1])
    return best[2], best[1], [{"k": k, "silhouette": s} for k, s, _ in candidates]


def _select_subtypes(dist: np.ndarray, min_cluster_size: int,
                     silhouette_threshold: float) -> Dict[str, Any]:
    """
    Split one combination's samples into outliers and subtypes, in that order.

    1. Outliers: with m = max(min_cluster_size, MIN_SUBTYPE_FRACTION * n), a sample is an
       outlier if its distance to its (m-1)-th nearest neighbour is above Tukey's far-out fence,
       i.e. too few samples resemble it to form a recurring configuration. This runs first
       because one remote sample otherwise absorbs a whole branch and the first cut splits
       it off instead of the real structure.
    2. Subtypes: the remaining samples are clustered with average linkage and the cut with
       the highest average silhouette is kept if it exceeds silhouette_threshold, which is
       the one calibrated for this combination by _null_threshold.
    """
    n = dist.shape[0]
    min_subtype_size = max(min_cluster_size, int(np.ceil(MIN_SUBTYPE_FRACTION * n)))
    result = {
        "labels": np.ones(n, dtype=int),
        "outlier_mask": np.zeros(n, dtype=bool),
        "has_substructure": False,
        "silhouette": None,
        "min_subtype_size": min_subtype_size,
        "candidates": [],
    }
    if n < MIN_SAMPLES_FOR_CLUSTERING:
        return result

    outlier_mask = _flag_outliers(dist, min_subtype_size)
    inliers = np.where(~outlier_mask)[0]
    labels = np.zeros(n, dtype=int)
    labels[inliers] = 1
    result.update(labels=labels, outlier_mask=outlier_mask)

    best = _best_cut(dist[np.ix_(inliers, inliers)], min_subtype_size)
    if best is None:
        return result

    cut, silhouette, candidates = best
    result["silhouette"] = silhouette
    result["candidates"] = candidates
    if silhouette > silhouette_threshold:
        labels[inliers] = cut
        result["has_substructure"] = True
    return result


def _null_quantile(draw_one, n_ep: int, min_subtype_size: int, draws: int = NULL_DRAWS):
    """
    NULL_QUANTILE of the best silhouette reached over structure-free draws from draw_one().

    Every draw runs the whole selection - outlier removal, linkage, the size-constrained k
    search, the maximum over k - so the quantile absorbs the optimism of maximising over k,
    which is most of what makes a fixed cut-off too low.

    Returns (quantile or None, draws, draws that yielded an admissible cut).
    """
    reached = []
    for _ in range(draws):
        dist = _structure_distance(draw_one(), n_ep)
        inliers = np.where(~_flag_outliers(dist, min_subtype_size))[0]
        best = _best_cut(dist[np.ix_(inliers, inliers)], min_subtype_size)
        if best is not None:
            reached.append(best[1])
    if len(reached) < max(1, int(np.ceil(NULL_MIN_CUT_SHARE * draws))):
        return None, draws, len(reached)  # too few cuts to place a quantile
    return float(np.percentile(reached, NULL_QUANTILE)), draws, len(reached)


def _null_threshold(ep_block: np.ndarray, ee_block: np.ndarray, min_cluster_size: int,
                    draws: int = NULL_DRAWS) -> Dict[str, Any]:
    """
    The silhouette structure-free data reaches under this same search, at NULL_QUANTILE.

    Two references are used and the stricter wins, because each leaves a hole the other
    covers:

    - unimodal: a Gaussian matched to the mean and covariance of the standardized features.
      It keeps the correlation between features and has a single mode, so it asks whether an
      accepted cut reflects real multimodality or is just a cut through one elongated cloud.
    - independent_contacts: each distance column permuted independently across samples. It
      keeps every marginal exactly, including the
      ensemble's heavy quantisation, so it asks whether the subtypes reflect contacts that
      vary together. The Gaussian cannot ask this: it produces no duplicate samples, while
      the real data has many, and duplicates alone drive the silhouette to 1.0.

    The permutation null is skipped for a combination with only one distance column - a
    single enhancer and no enhancer-enhancer pair. Permuting one column only reorders the
    samples, so the "null" is the observed data again, its quantile equals the observed
    silhouette, and the strict comparison below would reject every such combination.

    When neither null yields enough admissible cuts to place a quantile, which happens when
    the samples collapse onto one geometry, there is nothing to test a cut against. The
    threshold is then NO_THRESHOLD and the combination is reported as a single subtype.
    """
    features = _pairwise_features(ep_block, ee_block)
    n, n_ep = features.shape[0], ep_block.shape[1]
    min_subtype_size = max(min_cluster_size, int(np.ceil(MIN_SUBTYPE_FRACTION * n)))
    permutable = ep_block.shape[1] + ee_block.shape[1]
    rng = np.random.default_rng(CALIBRATION_SEED)

    standardized = _standardize(features)
    covariance = np.atleast_2d(np.cov(standardized, rowvar=False))
    eigenvalues, eigenvectors = np.linalg.eigh(covariance)
    factor = eigenvectors @ np.diag(np.sqrt(np.clip(eigenvalues, 0.0, None)))

    def unimodal():
        return rng.standard_normal(features.shape) @ factor.T

    def independent_contacts():
        shuffle = lambda block: np.column_stack(
            [rng.permutation(block[:, j]) for j in range(block.shape[1])])
        return _pairwise_features(shuffle(ep_block),
                                  shuffle(ee_block) if ee_block.shape[1] else ee_block)

    samplers = [("unimodal", unimodal)]
    if permutable >= 2:
        samplers.append(("independent_contacts", independent_contacts))

    quantiles, drawn, cuts = {}, {}, {}
    for name, sampler in samplers:
        quantiles[name], drawn[name], cuts[name] = _null_quantile(
            sampler, n_ep, min_subtype_size, draws)

    usable = [q for q in quantiles.values() if q is not None]
    return {
        "silhouette_threshold": max(usable) if usable else NO_THRESHOLD,
        "calibrated": bool(usable),
        "null_quantiles": {k: (None if v is None else round(v, 4))
                           for k, v in quantiles.items()},
        "null_draws": drawn,
        "null_cuts_found": cuts,
    }


def _subtype_stability(features: np.ndarray, n_ep: int, groups: List[np.ndarray],
                       min_cluster_size: int, silhouette_threshold: float,
                       resamples: int = STABILITY_RESAMPLES) -> List[Optional[float]]:
    """
    Cluster-wise Jaccard stability (Hennig 2007): would this subtype survive a different draw?

    Each resample reruns outlier removal and the selection of the cut, and every reported
    subtype is scored against its best match in the resampled partition. Samples are subsampled without replacement rather
    than bootstrapped, because duplicated samples sit at distance exactly zero and inflate
    the silhouette of the cut being tested. The calibrated threshold is held fixed across
    resamples, so what is measured is the stability of the partition, not of the calibration.
    """
    if not groups:
        return []
    if len(groups) < 2:
        return [None]  # a single subtype is the absence of a finding; there is nothing to lose
    n = features.shape[0]
    size = int(round(STABILITY_FRACTION * n))
    if size < MIN_SAMPLES_FOR_CLUSTERING:
        return [None] * len(groups)

    reference = [set(group.tolist()) for group in groups]
    rng = np.random.default_rng(CALIBRATION_SEED + 1)
    scores = [[] for _ in reference]
    for _ in range(resamples):
        picked = rng.choice(n, size, replace=False)
        selection = _select_subtypes(_structure_distance(features[picked], n_ep),
                                     min_cluster_size, silhouette_threshold)
        labels = selection["labels"]
        labels[selection["outlier_mask"]] = 0
        # A resample in which no cut is accepted has dissolved every subtype: they score 0,
        # not their overlap with the one group that is left, which would credit a large
        # subtype with its own share of the samples.
        resampled = ([set(picked[np.where(labels == lbl)[0]].tolist())
                      for lbl in np.unique(labels[labels > 0])]
                     if selection["has_substructure"] else [])
        kept = set(picked.tolist())
        for index, members in enumerate(reference):
            shared = members & kept
            if not shared:
                continue
            scores[index].append(
                max((len(shared & other) / len(shared | other) for other in resampled),
                    default=0.0))

    return [float(np.mean(s)) if s else 0.0 for s in scores]


def _stability_label(score: Optional[float]) -> str:
    """How a subtype's Jaccard should be read; the front-end can key its styling off this."""
    if score is None:
        return "not_estimated"
    if score >= STABILITY_STABLE:
        return "stable"
    if score >= STABILITY_BORDERLINE:
        return "borderline"
    return "unstable"


def _cached_calibration(cache_key: Any) -> Dict[str, Any]:
    entry = _CALIBRATION_CACHE.get(cache_key)
    if entry is None:
        if len(_CALIBRATION_CACHE) >= _CALIBRATION_CACHE_LIMIT:
            _CALIBRATION_CACHE.clear()
        entry = {}
        _CALIBRATION_CACHE[cache_key] = entry
    return entry


@router.post("/combination-structure-analysis")
async def combination_structure_analysis(
    request: Request,
    cell_line: str = Query(..., description="Cell line name (e.g., Calu3)"),
    chrId: str = Query(..., description="Chromosome ID (e.g., chr8)"),
    start_value: int = Query(..., description="Start position (e.g., 127200000)"),
    end_value: int = Query(..., description="End position (e.g., 127750000)"),
    resolution: int = Query(5000, description="Genomic resolution in bp (default: 5000)"),
    regulation_threshold: float = Query(114.292, description="Distance threshold for regulation (default: 114.292)"),
    min_cluster_size: int = Query(3, ge=2, description="Minimum subtype size; the effective minimum is max(this, 5% of samples) (default: 3)"),
):
    """
    Perform structure analysis for a specific enhancer combination.
    Triggered when user clicks on a combination text (e.g., "Beads: [77] 501 (10.02%)").
    For upload mode: send multipart/form-data with distance_matrix (npz file) and body (JSON).

    The silhouette threshold is calibrated against this combination's own null and each
    subtype is scored for resampling stability. Both are cached per combination; the first
    call on a large combination takes noticeably longer than the later ones.
    """
    try:
        # Parse request body and optional distance matrix based on content-type
        content_type = request.headers.get("content-type", "")

        if "multipart/form-data" in content_type:
            form = await request.form()
            distance_file = form.get("distance_matrix")
            if distance_file and hasattr(distance_file, "read"):
                content = await distance_file.read()
                distance_data = np.load(io.BytesIO(content))
                distance_df = _load_distance_matrix(distance_data)
            else:
                distance_df = None
            body_str = form.get("body")
            if not body_str:
                raise HTTPException(status_code=400, detail="Request body (body field) is required")
            request_body = CombinationStructureRequest(**json.loads(body_str))
        else:
            body_bytes = await request.body()
            if not body_bytes:
                raise HTTPException(status_code=400, detail="Request body is required")
            request_body = CombinationStructureRequest(**json.loads(body_bytes))
            distance_df = None

        bead_ids = request_body.bead_ids
        promoter_bead_indices = request_body.promoter_bead_indices
        enhancer_indices = request_body.enhancer_indices

        # Load distance data from disk if not provided in request
        if distance_df is None:
            distance_filename = f"{cell_line}_{chrId}_{start_value}_{end_value}_converted_distance.npz"
            distance_file_path = DATA_DIR / distance_filename

            if not distance_file_path.exists():
                raise HTTPException(
                    status_code=404,
                    detail=f"Distance data file not found: {distance_filename}. For upload mode, please provide distance_matrix in the request."
                )

            distance_data = np.load(distance_file_path)
            distance_df = _load_distance_matrix(distance_data)
        
        # Get enhancer bins
        all_bins_density = None
        if request_body.enhancer_bins:
            all_bins_density = [b.model_dump() for b in request_body.enhancer_bins]
        else:
            try:
                bins_response = await get_enhancer_bins_density(cell_line, chrId, start_value, end_value, resolution)
                all_bins_density = bins_response["bins_density"]
            except HTTPException:
                raise HTTPException(
                    status_code=400,
                    detail="Enhancer bins not provided and not found on server."
                )
        
        if not all_bins_density or not enhancer_indices:
            raise HTTPException(status_code=400, detail="Missing enhancer bins or indices")
        
        selected_enhancer_bins = [all_bins_density[i] for i in enhancer_indices if i < len(all_bins_density)]
        if not selected_enhancer_bins:
            raise HTTPException(status_code=400, detail="Invalid enhancer indices")
        
        n_beads = int((end_value - start_value) // resolution)
        target_index = int(promoter_bead_indices[0]) if promoter_bead_indices else int((127735000 - start_value) // resolution)
        distances = distance_df.to_numpy()
        pair_to_col = _pair_columns(n_beads)

        # The same candidates, measured the same way, as in the enhancer-promoter analysis,
        # so a combination holds the same structures here as it does there.
        candidates = _enhancer_candidates(
            selected_enhancer_bins, start_value, resolution, n_beads, target_index,
            distances, pair_to_col, regulation_threshold)
        if not candidates:
            raise HTTPException(status_code=400, detail="No valid enhancer-promoter pairs")

        by_bead = {c["bead_index"]: c for c in candidates}
        missing = [bid for bid in bead_ids if bid not in by_bead]
        if missing:
            raise HTTPException(
                status_code=400,
                detail=f"Some bead_ids {missing} do not match the selected enhancer beads."
            )
        members = sorted((by_bead[bid] for bid in set(bead_ids)), key=lambda c: c["idx"])
        if any(c["chain_bound"] for c in members):
            raise HTTPException(
                status_code=400,
                detail="The combination contains a bead whose contact with the promoter is fixed by chain connectivity; such beads are not part of any combination."
            )

        # Step 1: the structures in which exactly this set of tested enhancers is in contact
        member_idx = {c["idx"] for c in members}
        in_combo = np.ones(distances.shape[0], dtype=bool)
        for c in candidates:
            if c["chain_bound"]:
                continue
            close = c["ep"] <= regulation_threshold
            in_combo &= close if c["idx"] in member_idx else ~close
        sample_indices_in_combo = [int(i) for i in np.flatnonzero(in_combo)]
        n_samples = len(sample_indices_in_combo)

        # The pairwise distances that describe a structure: every enhancer to the promoter,
        # and every enhancer to every other enhancer of the combination. Between regions the
        # distance is the smallest over their beads. Every structure here realises the same
        # enhancer set, so the columns line up across structures.
        ep_block = np.column_stack([c["ep"][in_combo] for c in members]).reshape(n_samples, -1)
        ee_columns = [
            _region_distance(distances, pair_to_col, a["beads"], b["beads"])[in_combo]
            for i, a in enumerate(members) for b in members[i + 1:]
        ]
        ee_block = (np.column_stack(ee_columns) if ee_columns
                    else np.zeros((n_samples, 0))).reshape(n_samples, -1)
        n_ep = ep_block.shape[1]
        geo_matrix = _pairwise_features(ep_block, ee_block)

        if n_samples == 0:
            return {
                "success": True,
                "message": "No samples match this combination",
                "bead_ids": bead_ids,
                "sample_count": 0,
                "subtypes": [],
                "medoids": [],
                "outlier_sample_indices": [],
            }

        if n_samples == 1:
            return {
                "success": True,
                "bead_ids": bead_ids,
                "sample_count": 1,
                "sample_indices": sample_indices_in_combo,
                "structure_features": {
                    "n_ep": n_ep,
                    "distance_mean": geo_matrix[0].tolist(),
                    "distance_std": [0.0] * geo_matrix.shape[1],
                },
                "subtypes": [{
                    "subtype_id": 1,
                    "sample_count": 1,
                    "sample_indices": sample_indices_in_combo,
                    "medoid_sample_index": sample_indices_in_combo[0],
                    "medoid_tied_candidates": 1,
                    "stability": None,
                    "stability_label": "not_estimated",
                }],
                "medoids": [sample_indices_in_combo[0]],
                "outlier_sample_indices": [],
                "total_samples_in_dataset": distance_df.shape[0],
            }

        geo_mean = np.mean(geo_matrix, axis=0)
        geo_std = np.std(geo_matrix, axis=0)

        # Step 2: Structure distances (Euclidean on the standardized pairwise distances, with
        # the EP and EE blocks weighted equally, scaled to [0, 1]). All samples here share
        # the same enhancer set, so no set-distance term is needed.
        geo_dists_norm = _structure_distance(geo_matrix, n_ep)
        
        # Step 3: Outliers first, then subtypes by average linkage. The cut is accepted
        # against a threshold calibrated on this combination's own null, not a constant.
        cache_key = (cell_line, chrId, start_value, end_value, resolution, regulation_threshold,
                     tuple(sorted(bead_ids)), min_cluster_size, n_samples)
        cached = _cached_calibration(cache_key)
        if "threshold" not in cached:
            cached["threshold"] = _null_threshold(ep_block, ee_block, min_cluster_size)
        calibration = cached["threshold"]

        selection = _select_subtypes(geo_dists_norm, min_cluster_size,
                                     calibration["silhouette_threshold"])
        labels = selection["labels"]
        outlier_mask = selection["outlier_mask"]

        subtype_groups = sorted(
            (np.where(labels == lbl)[0] for lbl in np.unique(labels[~outlier_mask])),
            key=len,
            reverse=True,
        )

        # Step 4: how reproducible each subtype is. Silhouette says the groups are separated
        # in this sample; stability says they would still be there in another one, which is
        # the claim the view actually makes by calling them recurring configurations.
        if "stability" not in cached:
            cached["stability"] = _subtype_stability(
                geo_matrix, n_ep, subtype_groups, min_cluster_size,
                calibration["silhouette_threshold"])
        stability = cached["stability"]
        if len(stability) != len(subtype_groups):  # cache filled under a different threshold
            stability = [None] * len(subtype_groups)

        subtype_info = []
        for subtype_id, local_indices in enumerate(subtype_groups, start=1):
            sub_dists = geo_dists_norm[np.ix_(local_indices, local_indices)]
            # Distances are heavily quantised, so many samples tie for medoid. The tie goes
            # to the lowest sample index, so the pick is the same on every run; it is still
            # one of several identical geometries, not a distinguished structure.
            sums = sub_dists.sum(axis=1)
            tied = np.flatnonzero(np.isclose(sums, sums.min()))
            medoid_local_idx = int(tied[0])
            medoid_ties = int(len(tied))
            score = stability[subtype_id - 1]
            subtype_info.append({
                "subtype_id": subtype_id,
                "sample_count": int(len(local_indices)),
                "sample_indices": [int(sample_indices_in_combo[i]) for i in local_indices],
                "medoid_sample_index": int(sample_indices_in_combo[local_indices[medoid_local_idx]]),
                "medoid_tied_candidates": medoid_ties,
                "stability": None if score is None else round(float(score), 4),
                "stability_label": _stability_label(score),
            })
        
        return {
            "success": True,
            "bead_ids": bead_ids,
            "sample_count": n_samples,
            "sample_indices": sample_indices_in_combo[:100],
            # Mean and spread of each pairwise distance: n_ep enhancer-promoter distances
            # first, then the enhancer-enhancer distances.
            "structure_features": {
                "n_ep": n_ep,
                "distance_mean": geo_mean.tolist(),
                "distance_std": geo_std.tolist(),
            },
            "subtypes": subtype_info,
            "medoids": [s["medoid_sample_index"] for s in subtype_info],
            "outlier_sample_indices": [int(sample_indices_in_combo[i]) for i in np.where(outlier_mask)[0]],
            "cluster_selection": {
                "has_substructure": selection["has_substructure"],
                "silhouette": selection["silhouette"],
                # None when no null could be estimated: no cut is accepted then
                "silhouette_threshold": (calibration["silhouette_threshold"]
                                         if calibration["calibrated"] else None),
                "threshold_calibrated": calibration["calibrated"],
                "threshold_source": ("null_quantile" if calibration["calibrated"]
                                     else "not_estimated"),
                "null_quantile": NULL_QUANTILE,
                "null_quantiles": calibration["null_quantiles"],
                "null_draws": calibration["null_draws"],
                "null_cuts_found": calibration["null_cuts_found"],
                "min_subtype_size": selection["min_subtype_size"],
                "candidates": selection["candidates"],
                "stability_thresholds": {"stable": STABILITY_STABLE,
                                         "borderline": STABILITY_BORDERLINE},
            },
            "total_samples_in_dataset": distance_df.shape[0],
        }
        
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
