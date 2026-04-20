from fastapi import APIRouter, HTTPException, Query, Request, File, UploadFile
from pydantic import BaseModel
from pathlib import Path
import pandas as pd
import numpy as np
import scipy.sparse as sp
from scipy.cluster.hierarchy import linkage, fcluster
from scipy.spatial.distance import pdist, squareform
import pyBigWig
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
    Calculate enhancer bins using density method.
    Based on the logic from enhancer_process.ipynb.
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
        
        # Helper function to count enhancers overlapping with a bin
        def enhancer_count(bin_start, bin_end, enhancers):
            return sum(
                1 for e in enhancers
                if e['start'] < bin_end and e['end'] > bin_start
            )
        
        # Generate 5kb grid windows and mark enhancer coverage
        window_has_enh = []
        for pos in range(start_value, end_value, resolution):
            start_pos, end_pos = pos, pos + resolution
            has_enh = any((e['start'] < end_pos and e['end'] > start_pos) for e in potential_enhs)
            window_has_enh.append((start_pos, end_pos, has_enh))
        
        # Merge close windows if gap <= resolution
        active_windows = [w for w in window_has_enh if w[2]]
        merged = []
        if active_windows:
            curr_s, curr_e, _ = active_windows[0]
            for i in range(1, len(active_windows)):
                next_s, next_e, _ = active_windows[i]
                if next_s - curr_e <= resolution:
                    curr_e = next_e
                else:
                    merged.append((curr_s, curr_e))
                    curr_s, curr_e = next_s, next_e
            merged.append((curr_s, curr_e))
        
        # Use density method to select final bins
        final_bins = []
        
        for s, e in merged:
            bin_indices = range(
                int((s - start_value) // resolution),
                int((e - start_value) // resolution) + 1
            )
            
            best_bin = None
            best_score = 0
            
            for idx in bin_indices:
                bin_start = start_value + idx * resolution
                bin_end = bin_start + resolution
                
                if bin_end <= s or bin_start >= e:
                    continue
                
                score = enhancer_count(bin_start, bin_end, potential_enhs)
                
                if score > best_score:
                    best_score = score
                    best_bin = (bin_start, bin_end)
            
            if best_bin is not None and best_score > 0:
                final_bins.append(best_bin)
        
        # Convert bins to the format expected by frontend
        bins_density = []
        for start_pos, end_pos in final_bins:
            bins_density.append({
                "start": int(start_pos),
                "end": int(end_pos),
                "center": int((start_pos + end_pos) / 2),
                "length": int(end_pos - start_pos)
            })
        
        return {
            "success": True,
            "cell_line": cell_line,
            "chromosome": chrId,
            "region": f"{start_value}-{end_value}",
            "resolution": resolution,
            "enhancer_regions_count": len(potential_enhs),
            "merged_regions": [{"start": int(s), "end": int(e)} for s, e in merged],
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
        
        def position_to_bead_index(pos):
            return int((pos - start_value) // resolution)
        
        def build_pair_index_map(n_beads):
            col = 0
            pair_map = {}
            for i in range(n_beads):
                for j in range(i + 1, n_beads):
                    pair_map[(i, j)] = col
                    col += 1
            return pair_map
        
        pair_to_col = build_pair_index_map(n_beads)
        
        # Create enhancer DataFrame
        enhancer_data = []
        for idx, bin_data in enumerate(selected_enhancer_bins):
            center = bin_data["center"]
            bead_index = position_to_bead_index(center)
            
            # Find the target promoter bead (assume first one for now)
            if promoter_bead_indices:
                target_index = int(promoter_bead_indices[0])  # Use first promoter bead as target
            else:
                # Default to MYC position if no promoter specified
                target_index = position_to_bead_index(127735000)
            
            # Calculate pair_col index
            pair_col = pair_to_col.get((min(bead_index, target_index), max(bead_index, target_index)))
            
            if pair_col is not None:
                enhancer_data.append({
                    "idx": int(idx),
                    "start": int(bin_data["start"]),
                    "end": int(bin_data["end"]),
                    "center": int(center),
                    "bead_index": int(bead_index),
                    "pair_col": int(pair_col)
                })
        
        enhancer_df = pd.DataFrame(enhancer_data)
        
        if enhancer_df.empty:
            target_index = int(promoter_bead_indices[0]) if promoter_bead_indices else position_to_bead_index(127735000)
            return {
                "beads": [],
                "significant_combinations": [],
                "target_index": target_index
            }
        
        # Analysis calculations (matching notebook logic)
        category_counter = Counter()
        enhancer_category_counter = defaultdict(Counter)
        
        for sample_idx in range(distance_df.shape[0]):
            regulated_enhancers = []
            
            for _, row in enhancer_df.iterrows():
                dist = distance_df.iloc[sample_idx, row["pair_col"]]
                if dist <= regulation_threshold:
                    regulated_enhancers.append(row["idx"])
            
            k = len(regulated_enhancers)
            
            if k == 0:
                continue
                
            category_counter[k] += 1
            
            for e in regulated_enhancers:
                enhancer_category_counter[e][k] += 1
        
        # Calculate proportions and enrichment
        enhancer_proportions = {}
        for e_idx in range(len(selected_enhancer_bins)):
            counter = enhancer_category_counter[e_idx]
            total_e_active = sum(counter.values())
            
            if total_e_active > 0:
                enhancer_proportions[e_idx] = {k: v / total_e_active for k, v in counter.items()}
            else:
                enhancer_proportions[e_idx] = {}
        
        all_k = sorted(category_counter.keys()) if category_counter else []
        avg_proportions = {}
        num_total_enhancers = len(selected_enhancer_bins)
        
        for k in all_k:
            sum_p = sum(enhancer_proportions[e_idx].get(k, 0) for e_idx in range(num_total_enhancers))
            avg_proportions[k] = sum_p / num_total_enhancers if num_total_enhancers > 0 else 0
        
        # Calculate enrichment
        enrichment = defaultdict(dict)
        for e_idx in range(num_total_enhancers):
            for k in all_k:
                p_e_k = enhancer_proportions[e_idx].get(k, 0)
                avg_p_k = avg_proportions[k]
                
                if avg_p_k > 0:
                    enrichment[e_idx][k] = p_e_k / avg_p_k
                else:
                    enrichment[e_idx][k] = 0.0
        
        # Calculate joint combinations
        joint_combinations = defaultdict(Counter)
        
        for sample_idx in range(distance_df.shape[0]):
            regulated_enhancers = []
            
            for _, row in enhancer_df.iterrows():
                dist = float(distance_df.iloc[sample_idx, row["pair_col"]])
                if dist <= regulation_threshold:
                    regulated_enhancers.append(int(row["idx"]))
            
            k = len(regulated_enhancers)
            
            if k < 1:
                continue
            
            combo = tuple(sorted(regulated_enhancers))
            joint_combinations[k][combo] += 1
        
        # Prepare joint combinations result
        joint_records = []
        for k, combo_counter in joint_combinations.items():
            total_k = sum(combo_counter.values())
            
            for combo, cnt in combo_counter.items():
                enhancer_coords = [selected_enhancer_bins[i] for i in combo]
                enhancer_bead_indices = [int(enhancer_df.iloc[i]["bead_index"]) for i in combo if i < len(enhancer_df)]
                
                joint_records.append({
                    "regulation_k": int(k),
                    "enhancer_indices": list(combo),
                    "enhancer_bead_indices": enhancer_bead_indices,
                    "enhancers": enhancer_coords,
                    "count": int(cnt),
                    "percentage": float(cnt / total_k * 100) if total_k > 0 else 0.0
                })
        
        # Sort combinations
        joint_records.sort(key=lambda x: (x["regulation_k"], -x["percentage"]))
        
        # Prepare target index
        target_index = int(promoter_bead_indices[0]) if promoter_bead_indices else position_to_bead_index(127735000)
        
        # Prepare beads data in new format
        beads_data = []
        for e_idx in range(num_total_enhancers):
            # Get bead index for this enhancer
            bead_index = int(enhancer_df.iloc[e_idx]["bead_index"]) if e_idx < len(enhancer_df) else e_idx
            
            # Get enrichment data for all k categories
            enrichment_dict = {str(k): float(v) for k, v in enrichment[e_idx].items()} if enrichment[e_idx] else {}
            
            # Get total active events (total count across all k categories)
            total_active_events = sum(enhancer_category_counter[e_idx].values()) if enhancer_category_counter[e_idx] else 0
            
            beads_data.append({
                "bead_id": bead_index,
                "enrichment": enrichment_dict,
                "total_active_events": int(total_active_events)
            })
        
        # Prepare significant combinations in new format
        # Calculate total samples for global percentage
        total_samples = distance_df.shape[0]
        
        significant_combinations_data = []
        for record in joint_records:
            k = record["regulation_k"]
            # Include all combinations (k >= 1)
            # k=1: single enhancer working alone (frontend should not show loops for this case)
            # k>=2: multiple enhancers co-regulating (frontend shows loops between enhancers)
                
            bead_ids = record.get("enhancer_bead_indices", [])
            count = record["count"]
            k_category_total = category_counter.get(k, 0)
            proportion = count / k_category_total if k_category_total > 0 else 0.0
            global_percentage = count / total_samples * 100 if total_samples > 0 else 0.0
            
            significant_combinations_data.append({
                "bead_ids": bead_ids,
                "count": count,
                "k_category_total": k_category_total,
                "proportion": float(proportion),
                "global_percentage": float(global_percentage),
                "k": int(k)
            })
        
        # Sort by k first, then by global_percentage descending within each k
        significant_combinations_data.sort(key=lambda x: (x["k"], -x["global_percentage"]))
        
        return {
            "beads": beads_data,
            "significant_combinations": significant_combinations_data,
            "target_index": target_index,
            "total_samples": total_samples
        }
        
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/combination-structure-analysis")
async def combination_structure_analysis(
    request: Request,
    cell_line: str = Query(..., description="Cell line name (e.g., Calu3)"),
    chrId: str = Query(..., description="Chromosome ID (e.g., chr8)"),
    start_value: int = Query(..., description="Start position (e.g., 127200000)"),
    end_value: int = Query(..., description="End position (e.g., 127750000)"),
    resolution: int = Query(5000, description="Genomic resolution in bp (default: 5000)"),
    regulation_threshold: float = Query(114.292, description="Distance threshold for regulation (default: 114.292)"),
    alpha: float = Query(0.7, description="Weight for Jaccard distance in combined metric (default: 0.7)"),
    min_cluster_size: int = Query(2, description="Min samples for a cluster subtype (default: 2)"),
):
    """
    Perform structure analysis for a specific enhancer combination.
    Triggered when user clicks on a combination text (e.g., "Beads: [77] 501 (10.02%)").
    For upload mode: send multipart/form-data with distance_matrix (npz file) and body (JSON).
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
        
        def position_to_bead_index(pos):
            return int((pos - start_value) // resolution)
        
        def build_pair_index_map(n_beads):
            col = 0
            pair_map = {}
            for i in range(n_beads):
                for j in range(i + 1, n_beads):
                    pair_map[(i, j)] = col
                    col += 1
            return pair_map
        
        pair_to_col = build_pair_index_map(n_beads)
        
        # Build enhancer_df: idx -> bead_index, pair_col
        enhancer_data = []
        bead_id_to_enhancer_idx = {}
        for idx, bin_data in enumerate(selected_enhancer_bins):
            center = bin_data["center"]
            bead_index = position_to_bead_index(center)
            pair_col = pair_to_col.get((min(bead_index, target_index), max(bead_index, target_index)))
            if pair_col is not None:
                enhancer_data.append({
                    "idx": int(idx),
                    "bead_index": int(bead_index),
                    "pair_col": int(pair_col)
                })
                bead_id_to_enhancer_idx[bead_index] = idx
        
        enhancer_df = pd.DataFrame(enhancer_data)
        if enhancer_df.empty:
            raise HTTPException(status_code=400, detail="No valid enhancer-promoter pairs")
        
        # Map bead_ids to enhancer indices (idx in enhancer_df)
        combo_enhancer_indices = []
        for bid in bead_ids:
            if bid in bead_id_to_enhancer_idx:
                combo_enhancer_indices.append(bead_id_to_enhancer_idx[bid])
        combo_enhancer_indices = sorted(set(combo_enhancer_indices))
        
        if len(combo_enhancer_indices) != len(bead_ids):
            raise HTTPException(
                status_code=400,
                detail=f"Some bead_ids {bead_ids} do not match enhancer beads. Found: {combo_enhancer_indices}"
            )
        
        combo_set = frozenset(combo_enhancer_indices)
        
        # Get bead indices and enhancer-enhancer pair columns for combo
        combo_rows = enhancer_df[enhancer_df["idx"].isin(combo_enhancer_indices)]
        combo_bead_indices = combo_rows["bead_index"].tolist()
        
        # Enhancer-enhancer pair columns
        ee_pair_cols = []
        for i, bi in enumerate(combo_bead_indices):
            for bj in combo_bead_indices[i + 1:]:
                pc = pair_to_col.get((min(bi, bj), max(bi, bj)))
                if pc is not None:
                    ee_pair_cols.append(pc)
        
        # Step 1: Find samples belonging to this combination and build structure representation
        sample_indices_in_combo = []
        structure_data = []
        
        for sample_idx in range(distance_df.shape[0]):
            regulated = []
            ep_distances = []
            for _, row in enhancer_df.iterrows():
                dist = float(distance_df.iloc[sample_idx, row["pair_col"]])
                if dist <= regulation_threshold:
                    regulated.append(int(row["idx"]))
                    if row["idx"] in combo_enhancer_indices:
                        ep_distances.append(dist)
            
            if frozenset(regulated) != combo_set:
                continue
            
            sample_indices_in_combo.append(sample_idx)
            
            # Geometric features for this sample
            ep_dists = np.array(ep_distances) if ep_distances else np.array([0.0])
            min_d = float(np.min(ep_dists))
            mean_d = float(np.mean(ep_dists))
            std_d = float(np.std(ep_dists)) if len(ep_dists) > 1 else 0.0
            q10 = float(np.percentile(ep_dists, 10))
            q50 = float(np.percentile(ep_dists, 50))
            q90 = float(np.percentile(ep_dists, 90))
            
            ee_dists = []
            for pc in ee_pair_cols:
                ee_dists.append(float(distance_df.iloc[sample_idx, pc]))
            ee_mean = float(np.mean(ee_dists)) if ee_dists else 0.0
            
            geo_vec = np.array([min_d, mean_d, std_d, q10, q50, q90, ee_mean])
            structure_data.append({
                "sample_idx": sample_idx,
                "E_s": list(combo_enhancer_indices),
                "geometric": geo_vec,
                "ep_distances": ep_dists.tolist(),
            })
        
        n_samples = len(sample_indices_in_combo)
        if n_samples == 0:
            return {
                "success": True,
                "message": "No samples match this combination",
                "bead_ids": bead_ids,
                "sample_count": 0,
                "heterogeneity": None,
                "subtypes": [],
                "medoids": []
            }
        
        if n_samples == 1:
            return {
                "success": True,
                "bead_ids": bead_ids,
                "sample_count": 1,
                "sample_indices": sample_indices_in_combo,
                "heterogeneity": 0.0,
                "structure_features": {
                    "geometric_mean": structure_data[0]["geometric"].tolist(),
                    "geometric_std": [0.0] * 7,
                },
                "subtypes": [{
                    "subtype_id": 1,
                    "sample_count": 1,
                    "sample_indices": sample_indices_in_combo,
                    "medoid_sample_index": sample_indices_in_combo[0],
                }],
                "medoids": [sample_indices_in_combo[0]],
                "total_samples_in_dataset": distance_df.shape[0],
            }
        
        # Normalize geometric vectors for distance computation
        geo_matrix = np.array([s["geometric"] for s in structure_data])
        geo_mean = np.mean(geo_matrix, axis=0)
        geo_std = np.std(geo_matrix, axis=0)
        geo_std[geo_std < 1e-10] = 1.0
        geo_normalized = (geo_matrix - geo_mean) / geo_std
        
        # Step 2: Structure distances
        # Jaccard: for this combination, all samples have same E_s, so d_set = 0
        jaccard_dists = np.zeros((n_samples, n_samples))
        geo_dists = squareform(pdist(geo_normalized, "euclidean"))
        geo_max = np.max(geo_dists) if np.max(geo_dists) > 1e-10 else 1.0
        geo_dists_norm = geo_dists / geo_max
        combined_dists = alpha * jaccard_dists + (1 - alpha) * geo_dists_norm
        
        # Step 3: Heterogeneity H(G)
        triu_indices = np.triu_indices(n_samples, k=1)
        pair_dists = combined_dists[triu_indices]
        H_G = float(2 * np.sum(pair_dists) / (n_samples * (n_samples - 1))) if n_samples > 1 else 0.0
        
        # Step 4: Hierarchical clustering (average linkage)
        linkage_matrix = linkage(squareform(combined_dists), method="average")
        max_d = np.max(combined_dists)
        clusters = fcluster(linkage_matrix, t=max(0.01, max_d * 0.3), criterion="distance")
        unique_labels = np.unique(clusters)
        
        # Filter subtypes by min_cluster_size
        subtype_info = []
        for lbl in unique_labels:
            mask = clusters == lbl
            count = int(np.sum(mask))
            local_indices = np.where(mask)[0]
            sub_dists = combined_dists[np.ix_(local_indices, local_indices)]
            row_sums = np.sum(sub_dists, axis=1)
            medoid_local_idx = int(np.argmin(row_sums))
            medoid_global_idx = int(sample_indices_in_combo[local_indices[medoid_local_idx]])
            subtype_info.append({
                "subtype_id": int(lbl),
                "sample_count": count,
                "sample_indices": [int(sample_indices_in_combo[i]) for i in local_indices],
                "medoid_sample_index": medoid_global_idx,
            })
        
        subtype_info.sort(key=lambda x: -x["sample_count"])
        
        return {
            "success": True,
            "bead_ids": bead_ids,
            "sample_count": n_samples,
            "sample_indices": sample_indices_in_combo[:100],
            "heterogeneity": H_G,
            "structure_features": {
                "geometric_mean": geo_mean.tolist(),
                "geometric_std": geo_std.tolist(),
            },
            "subtypes": subtype_info,
            "medoids": [s["medoid_sample_index"] for s in subtype_info],
            "total_samples_in_dataset": distance_df.shape[0],
        }
        
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
