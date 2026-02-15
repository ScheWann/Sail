from fastapi import APIRouter, HTTPException, Query
from pathlib import Path
from typing import List
import pyBigWig
import numpy as np
import os

router = APIRouter()

# Get the base directory
BASE_DIR = Path(__file__).resolve().parent.parent.parent.parent
TRACKS_DIR = BASE_DIR / "Data" / "Tracks"

def normalize_data(data: List[float]) -> List[float]:
    """
    Normalize data using the specified method.
    """
    if not data or all(v == 0 for v in data):
        return data
    
    arr = np.array(data)
    
    # Log transformation, then min-max normalization, then gamma correction
    # Log transform (log2(x + 1) to handle zeros)
    log_transformed = np.log2(arr + 1)
    
    # Min-max normalization
    min_val = log_transformed.min()
    max_val = log_transformed.max()
    if max_val - min_val == 0:
        return [0.0] * len(data)
    normalized = (log_transformed - min_val) / (max_val - min_val)
    
    # Gamma transformation (gamma = 1.5)
    normalized = normalized ** 1.5
    return normalized.tolist()

def get_binned_data(bw_file: str, chrom: str, start: int, end: int, bin_size: int = 5000):
    """
    Extract data from a BigWig file for a specified region and compute the average values in bins of a given size.
    """
    bw = pyBigWig.open(bw_file)
    
    if chrom not in bw.chroms():
        print(f"Error: Chromosome {chrom} not found in file.")
        bw.close()
        return None

    # Calculate the number of bins needed to cover the region
    region_len = end - start
    num_bins = int(np.ceil(region_len / bin_size))
    
    actual_end = start + (num_bins * bin_size)
    
    chrom_len = bw.chroms(chrom)
    if actual_end > chrom_len:
        actual_end = chrom_len
    
    bin_values = bw.stats(chrom, start, actual_end, type="mean", nBins=num_bins)
    
    bw.close()
    
    bin_values = [v if v is not None else 0.0 for v in bin_values]
    
    return bin_values

@router.get("/binned-data")
async def get_tracks_binned_data(
    cell_line: str = Query(..., description="Cell line name (e.g., Calu3)"),
    chrId: str = Query(..., description="Chromosome ID (e.g., chr8)"),
    start_value: int = Query(..., description="Start position (e.g., 127200000)"),
    end_value: int = Query(..., description="End position (e.g., 127750000)"),
    tracks: List[str] = Query(..., description="List of track names (e.g., DNase, H3K4me1)"),
    normalize: bool = Query(False, description="Whether to normalize the data"),
):
    """
    Get binned data for multiple tracks in a specified genomic region.
    Returns averaged values in 5000bp bins for each track.
    Optionally normalizes the data using the specified method.
    """
    try:
        result = {
            "cell_line": cell_line,
            "chrId": chrId,
            "start_value": start_value,
            "end_value": end_value,
            "bin_size": 5000,
            "normalized": normalize,
            "tracks": {}
        }
        
        # Process each requested track
        for track_name in tracks:
            # Find the matching file for this track
            # Pattern: {cell_line}_{track_name}_*.bigWig
            pattern = f"{cell_line}_{track_name}_"
            matching_files = [
                f for f in TRACKS_DIR.iterdir() 
                if f.is_file() and f.name.startswith(pattern) and f.suffix == '.bigWig'
            ]
            
            if not matching_files:
                result["tracks"][track_name] = {
                    "error": f"Track file not found for {track_name}",
                    "data": []
                }
                continue
            
            track_file = str(matching_files[0])
            
            # Get binned data
            try:
                bin_values = get_binned_data(track_file, chrId, start_value, end_value, bin_size=5000)
                
                if bin_values is None:
                    result["tracks"][track_name] = {
                        "error": f"Chromosome {chrId} not found in {track_name}",
                        "data": []
                    }
                else:
                    # Apply normalization if requested
                    if normalize:
                        bin_values = normalize_data(bin_values)
                    
                    result["tracks"][track_name] = {
                        "filename": matching_files[0].name,
                        "num_bins": len(bin_values),
                        "data": bin_values
                    }
            except Exception as e:
                result["tracks"][track_name] = {
                    "error": str(e),
                    "data": []
                }
        
        return result
        
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
