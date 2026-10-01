from fastapi import APIRouter, File, HTTPException, Query, UploadFile
from pathlib import Path
from typing import List
import pyBigWig
import numpy as np
import os
import tempfile
import threading
import urllib.request
from collections import OrderedDict
from urllib.parse import urlparse

router = APIRouter()

# Get the base directory
BASE_DIR = Path(__file__).resolve().parent.parent.parent.parent
TRACKS_DIR = BASE_DIR / "Data" / "Tracks"

NEGATIVE_SIGNAL_MESSAGE = (
    "Only non-negative signals are supported: this track contains negative values "
    "in the region (minimum {lowest:g})."
)

def normalize_data(data: List[float]) -> List[float]:
    """
    Normalize data using the specified method.
    """
    if not data or all(v == 0 for v in data):
        return data
    
    arr = np.array(data)
    
    # Log transformation, then min-max normalization.
    # Gamma correction is applied on the frontend (user-adjustable slider).
    # Log transform (log2(x + 1) to handle zeros)
    log_transformed = np.log2(arr + 1)
    
    # Min-max normalization to [0, 1]
    min_val = log_transformed.min()
    max_val = log_transformed.max()
    if max_val - min_val == 0:
        return [0.0] * len(data)
    normalized = (log_transformed - min_val) / (max_val - min_val)
    return normalized.tolist()

def get_binned_data(bw_file: str, chrom: str, start: int, end: int, bin_size: int = 5000):
    """
    Mean signal per bin of a BigWig file over a region, taken over every base of the bin.

    A bigWig stores interval values, so this is the overlap-length weighted mean of the
    intervals in the bin. Bases without a stored value count as zero signal, whether the bin
    is uncovered entirely or only in part. exact=True reads the stored intervals themselves;
    the default answers from the file's zoom levels, which is only an approximation.

    Only non-negative signals are accepted (coverage-like tracks such as DNase or ChIP-seq).
    The log2(x + 1) used downstream is undefined below -1, and "no stored value counts as
    zero" has no meaning for a signed track, so a track with negative values is rejected.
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
    
    # "sum" adds up the covered bases only, so dividing by the bin width counts the rest as 0
    bin_sums = bw.stats(chrom, start, actual_end, type="sum", nBins=num_bins, exact=True)
    bin_width = (actual_end - start) / num_bins
    lowest = bw.stats(chrom, start, actual_end, type="min", exact=True)[0]

    bw.close()

    if lowest is not None and lowest < 0:
        raise HTTPException(
            status_code=400,
            detail=NEGATIVE_SIGNAL_MESSAGE.format(lowest=lowest),
        )

    bin_values = [v / bin_width if v is not None else 0.0 for v in bin_sums]
    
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
            except HTTPException as e:
                result["tracks"][track_name] = {
                    "error": str(e.detail),
                    "data": []
                }
            except Exception as e:
                result["tracks"][track_name] = {
                    "error": str(e),
                    "data": []
                }
        
        return result
        
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


# Remote bigWig reads (ENCODE). bigWig is indexed, so pyBigWig can fetch just the header, index and
# the blocks covering one region over HTTP range requests - a few hundred KB instead of a
# multi-GB download that the browser then had to store and upload back here.
REMOTE_TRACK_HOSTS = {"www.encodeproject.org", "encodeproject.org"}
REMOTE_CACHE_MAX = 256
_remote_bins_cache: "OrderedDict[tuple, List[float]]" = OrderedDict()
_remote_cache_lock = threading.Lock()


def _resolve_remote_url(url: str) -> str:
    """
    Follow ENCODE's @@download redirect to the signed S3 URL. pyBigWig's reader cannot open the
    encodeproject.org URL itself (it does not follow the 307), but reads the S3 one fine.
    """
    parsed = urlparse(url)
    if parsed.scheme != "https" or parsed.hostname not in REMOTE_TRACK_HOSTS:
        raise HTTPException(status_code=400, detail="Only https://www.encodeproject.org track URLs are supported")
    req = urllib.request.Request(url, headers={"Range": "bytes=0-0"})
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            return resp.geturl()
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"Could not reach track URL: {e}")


def _remote_binned_data(url: str, chrom: str, start: int, end: int, bin_size: int) -> List[float]:
    key = (url, chrom, start, end, bin_size)
    with _remote_cache_lock:
        cached = _remote_bins_cache.get(key)
        if cached is not None:
            _remote_bins_cache.move_to_end(key)
            return cached

    resolved = _resolve_remote_url(url)
    try:
        bin_values = get_binned_data(resolved, chrom, start, end, bin_size=bin_size)
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"Could not read remote bigWig: {e}")
    if bin_values is None:
        raise HTTPException(status_code=400, detail=f"Chromosome {chrom} not found in track file")

    with _remote_cache_lock:
        _remote_bins_cache[key] = bin_values
        _remote_bins_cache.move_to_end(key)
        while len(_remote_bins_cache) > REMOTE_CACHE_MAX:
            _remote_bins_cache.popitem(last=False)
    return bin_values


# Plain def on purpose: FastAPI runs it in the threadpool, so the blocking remote read does not
# stall the event loop for everyone else.
@router.get("/process-remote")
def process_remote_track(
    url: str = Query(..., description="ENCODE bigWig URL (https://www.encodeproject.org/...)"),
    chrId: str = Query(..., description="Chromosome ID (e.g., chr8)"),
    start_value: int = Query(..., description="Start position"),
    end_value: int = Query(..., description="End position"),
    track_name: str = Query(..., description="Display name for the track (e.g., Accession)"),
    resolution: int = Query(5000, description="Bin size in bp (must match bead end_value-start_value)"),
    normalize: bool = Query(False, description="Whether to normalize the data"),
):
    """
    Binned data for one region of a remote bigWig, read with HTTP range requests.
    Raw bins are cached per (url, region, resolution); normalisation is applied on top, so the
    normalised and raw requests for the same region share one remote read.
    """
    if resolution <= 0:
        raise HTTPException(status_code=400, detail="resolution must be a positive integer")

    bin_values = _remote_binned_data(url, chrId, start_value, end_value, resolution)
    if normalize:
        bin_values = normalize_data(bin_values)
    return {
        "track_name": track_name,
        "chrId": chrId,
        "start_value": start_value,
        "end_value": end_value,
        "bin_size": resolution,
        "normalized": normalize,
        "tracks": {
            track_name: {
                "data": bin_values,
                "num_bins": len(bin_values),
            }
        }
    }


@router.post("/process-file")
async def process_track_file(
    chrId: str = Query(..., description="Chromosome ID (e.g., chr8)"),
    start_value: int = Query(..., description="Start position"),
    end_value: int = Query(..., description="End position"),
    track_name: str = Query(..., description="Display name for the track (e.g., Accession)"),
    resolution: int = Query(5000, description="Bin size in bp (must match bead end_value-start_value)"),
    normalize: bool = Query(False, description="Whether to normalize the data"),
    file: UploadFile = File(...),
):
    """
    Process an uploaded bigWig file and return binned data.
    Used for ENCODE tracks downloaded to IndexedDB and sent from the frontend.
    resolution: bin size in bp, should match each bead's (end_value - start_value) from position CSV.
    """
    if file.filename and not file.filename.lower().endswith(('.bigwig', '.bw')):
        raise HTTPException(status_code=400, detail="File must be a bigWig (.bigWig or .bw)")
    
    if resolution <= 0:
        raise HTTPException(status_code=400, detail="resolution must be a positive integer")
    
    try:
        with tempfile.NamedTemporaryFile(suffix=".bigWig", delete=False) as tmp:
            content = await file.read()
            tmp.write(content)
            tmp_path = tmp.name
        
        try:
            bin_values = get_binned_data(tmp_path, chrId, start_value, end_value, bin_size=resolution)
            if bin_values is None:
                raise HTTPException(
                    status_code=400,
                    detail=f"Chromosome {chrId} not found in track file"
                )
            if normalize:
                bin_values = normalize_data(bin_values)
            return {
                "track_name": track_name,
                "chrId": chrId,
                "start_value": start_value,
                "end_value": end_value,
                "bin_size": resolution,
                "normalized": normalize,
                "tracks": {
                    track_name: {
                        "data": bin_values,
                        "num_bins": len(bin_values),
                    }
                }
            }
        finally:
            os.unlink(tmp_path)
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


# Beads carrying the same state form one region when at most this many beads without the
# state lie between them. The default joins only beads that are directly adjacent, so a region
# is a maximal run of consecutive beads carrying the state and no gap has to be chosen.
# Scripts/chromhmm_gap_sensitivity.ipynb sweeps this value.
MERGE_GAP_BEADS = 0


def _state_regions(
    segments: list,
    start_value: int,
    end_value: int,
    resolution: int,
    merge_gap_beads: int = MERGE_GAP_BEADS,
) -> list:
    """
    The regions one state forms on the beads, as dicts with:

    - beads: the beads of the region that carry the state. This is the region itself and is
      what an analysis of the region should measure;
    - bin_start, bin_end: its representative bead, the one with the most bases covered by the
      state (ties go upstream). This is where the region is drawn; one glyph per region keeps
      a fragmented state from covering the whole chain.

    Segments differ in length (200 bp to tens of kb), so a bead is scored by the bases its
    state covers, not by the number of segments touching it.
    """
    coverage = []
    for bin_start in range(start_value, end_value, resolution):
        bin_end = bin_start + resolution
        coverage.append(sum(
            max(0, min(s["end"], bin_end) - max(s["start"], bin_start)) for s in segments
        ))

    runs, current = [], []
    for bead, covered in enumerate(coverage):
        if covered <= 0:
            continue
        if current and bead - current[-1] - 1 > merge_gap_beads:
            runs.append(current)
            current = []
        current.append(bead)
    if current:
        runs.append(current)

    regions = []
    for beads in runs:
        representative = max(beads, key=lambda b: (coverage[b], -b))
        bin_start = start_value + representative * resolution
        regions.append({"bin_start": bin_start, "bin_end": bin_start + resolution, "beads": beads})
    return regions


def _process_chromhmm_bigbed(
    bb_path: str,
    chrom: str,
    start_value: int,
    end_value: int,
    resolution: int,
    merge_gap_beads: int = MERGE_GAP_BEADS,
) -> str:
    """
    Process a ChromHMM bigBed file and generate bins CSV.
    Returns CSV text: state,rgb,bin_start,bin_end,center,bead_index,length,region_beads
    One row per region of a state: its representative bead, then the beads of the region
    separated by spaces.
    """
    from collections import defaultdict

    def position_to_bead_index(pos: int) -> int:
        return (pos - start_value) // resolution

    def normalize_state_name(states: list) -> str:
        base_states = set()
        for state in states:
            if state in ["Enh1", "Enh2", "Enh"]:
                base_states.add("Enh")
            elif state in ["EnhG1", "EnhG2", "EnhG"]:
                base_states.add("EnhG")
            elif state in ["TssFlnk", "TssFlnkU", "TssFlnkD"]:
                base_states.add("TssFlnk")
            else:
                base_states.add(state)
        return list(base_states)[0] if len(base_states) == 1 else ", ".join(sorted(base_states))

    bb = pyBigWig.open(bb_path)
    if chrom not in bb.chroms():
        bb.close()
        raise ValueError(f"Chromosome {chrom} not found in bigBed")

    rgb_to_regions: dict[str, list] = defaultdict(list)
    intervals = bb.entries(chrom, start_value, end_value) or []
    for iv in intervals:
        if len(iv) == 3:
            s, e, name = iv
        else:
            s, e, name = iv[0], iv[1], None
        if name:
            fields = name.split("\t")
            if len(fields) >= 6:
                rgb = fields[5]
                rgb_to_regions[rgb].append({"start": int(s), "end": int(e), "state": fields[0]})

    state_to_rgb = {}
    for rgb, regions in rgb_to_regions.items():
        for r in regions:
            state_to_rgb[r["state"]] = rgb

    rgb_to_states = defaultdict(list)
    for state, rgb in state_to_rgb.items():
        rgb_to_states[rgb].append(state)

    all_results = []
    for rgb, states in rgb_to_states.items():
        unified_state = normalize_state_name(states)
        regions = rgb_to_regions[rgb]
        if not regions:
            continue

        for region in _state_regions(regions, start_value, end_value, resolution, merge_gap_beads):
            bin_start, bin_end = region["bin_start"], region["bin_end"]
            center = (bin_start + bin_end) // 2
            all_results.append({
                "state": unified_state,
                "rgb": rgb,
                "bin_start": bin_start,
                "bin_end": bin_end,
                "center": center,
                "bead_index": position_to_bead_index(center),
                "length": bin_end - bin_start,
                "region_beads": " ".join(str(b) for b in region["beads"]),
            })

    bb.close()

    all_results.sort(key=lambda r: r["bead_index"])
    lines = ["state,rgb,bin_start,bin_end,center,bead_index,length,region_beads"]
    for r in all_results:
        lines.append(f'{r["state"]},"{r["rgb"]}",{r["bin_start"]},{r["bin_end"]},{r["center"]},{r["bead_index"]},{r["length"]},{r["region_beads"]}')
    return "\n".join(lines)


@router.post("/process-chromhmm")
async def process_chromhmm_file(
    chrId: str = Query(..., description="Chromosome ID (e.g., chr8)"),
    start_value: int = Query(..., description="Start position"),
    end_value: int = Query(..., description="End position"),
    resolution: int = Query(5000, description="Bin size in bp (must match bead resolution)"),
    file: UploadFile = File(...),
):
    """
    Process an uploaded ChromHMM bigBed file and return bins CSV.
    Returns: state,rgb,bin_start,bin_end,center,bead_index,length
    """
    if file.filename and not file.filename.lower().endswith((".bigbed", ".bb")):
        raise HTTPException(
            status_code=400,
            detail="File must be a bigBed (.bigBed or .bb)"
        )
    if resolution <= 0:
        raise HTTPException(status_code=400, detail="resolution must be a positive integer")

    try:
        with tempfile.NamedTemporaryFile(suffix=".bigBed", delete=False) as tmp:
            content = await file.read()
            tmp.write(content)
            tmp_path = tmp.name
        try:
            csv_text = _process_chromhmm_bigbed(
                tmp_path, chrId, start_value, end_value, resolution
            )
            return {"csv": csv_text}
        finally:
            os.unlink(tmp_path)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/process-url")
async def process_track_url(
    track_url: str = Query(..., description="Full URL to bigWig file (e.g., from encodeproject.org)"),
    chrId: str = Query(..., description="Chromosome ID (e.g., chr8)"),
    start_value: int = Query(..., description="Start position"),
    end_value: int = Query(..., description="End position"),
    track_name: str = Query(..., description="Display name for the track"),
    resolution: int = Query(5000, description="Bin size in bp"),
    normalize: bool = Query(False, description="Whether to normalize the data"),
):
    """
    Download a bigWig file from URL and return binned data.
    Fallback when file is not yet in IndexedDB.
    """
    if not track_url or not (track_url.startswith("http://") or track_url.startswith("https://")):
        raise HTTPException(status_code=400, detail="Valid track_url is required")
    
    try:
        tmp_path = tempfile.mktemp(suffix=".bigWig")
        urllib.request.urlretrieve(track_url, tmp_path)
        
        try:
            bin_values = get_binned_data(
                tmp_path, chrId, start_value, end_value, bin_size=resolution
            )
            if bin_values is None:
                raise HTTPException(
                    status_code=400,
                    detail=f"Chromosome {chrId} not found in track file"
                )
            if normalize:
                bin_values = normalize_data(bin_values)
            return {
                "track_name": track_name,
                "chrId": chrId,
                "start_value": start_value,
                "end_value": end_value,
                "bin_size": resolution,
                "normalized": normalize,
                "tracks": {
                    track_name: {
                        "data": bin_values,
                        "num_bins": len(bin_values),
                    }
                }
            }
        finally:
            os.unlink(tmp_path)
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
