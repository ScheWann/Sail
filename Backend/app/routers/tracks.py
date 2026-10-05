import os
import tempfile
import threading
import urllib.request
from collections import OrderedDict, defaultdict
from typing import Dict, List
from urllib.parse import urlparse

import numpy as np
import pyBigWig
from fastapi import APIRouter, File, HTTPException, Query, UploadFile

router = APIRouter()

NEGATIVE_SIGNAL_MESSAGE = (
    "Only non-negative signals are supported: this track contains negative values "
    "in the region (minimum {lowest:g})."
)

# Remote bigWigs are read over HTTP range requests, so only the blocks covering the region are
# fetched. Reads are restricted to ENCODE and cached per (url, region, resolution).
REMOTE_TRACK_HOSTS = {"www.encodeproject.org", "encodeproject.org"}
REMOTE_CACHE_MAX = 256
_remote_bins_cache: "OrderedDict[tuple, List[float]]" = OrderedDict()
_remote_cache_lock = threading.Lock()

# Beads carrying a state form one region when at most this many beads without it lie between
# them; 0 joins only adjacent beads. Swept in Scripts/chromhmm_gap_sensitivity.ipynb.
MERGE_GAP_BEADS = 0

# ChromHMM sub-states reported under their base state.
STATE_ALIASES = {
    "Enh1": "Enh", "Enh2": "Enh",
    "EnhG1": "EnhG", "EnhG2": "EnhG",
    "TssFlnkU": "TssFlnk", "TssFlnkD": "TssFlnk",
}

CHROMHMM_CSV_HEADER = "state,rgb,bin_start,bin_end,center,bead_index,length,region_beads"


def normalize_data(data: List[float]) -> List[float]:
    """log2(x + 1), then min-max scaling to [0, 1]. Gamma is applied on the frontend."""
    if not data or all(v == 0 for v in data):
        return data
    log_values = np.log2(np.array(data) + 1)
    low, high = log_values.min(), log_values.max()
    if high == low:
        return [0.0] * len(data)
    return ((log_values - low) / (high - low)).tolist()


def get_binned_data(bw_file: str, chrom: str, start: int, end: int, bin_size: int) -> List[float]:
    """
    Mean signal of each bin of [start, end), counting bases without a stored value as zero.

    exact=True reads the stored intervals rather than the approximate zoom levels. Signed tracks
    are rejected: log2(x + 1) is undefined below -1 and zero-filling has no meaning for them.
    """
    bw = pyBigWig.open(bw_file)
    try:
        chrom_sizes = bw.chroms()
        if chrom not in chrom_sizes:
            raise HTTPException(status_code=400, detail=f"Chromosome {chrom} not found in track file")
        num_bins = int(np.ceil((end - start) / bin_size))
        actual_end = min(start + num_bins * bin_size, chrom_sizes[chrom])
        # "sum" adds up stored bases only, so dividing by the bin width zero-fills the rest
        bin_sums = bw.stats(chrom, start, actual_end, type="sum", nBins=num_bins, exact=True)
        lowest = bw.stats(chrom, start, actual_end, type="min", exact=True)[0]
    finally:
        bw.close()

    if lowest is not None and lowest < 0:
        raise HTTPException(status_code=400, detail=NEGATIVE_SIGNAL_MESSAGE.format(lowest=lowest))
    bin_width = (actual_end - start) / num_bins
    return [v / bin_width if v is not None else 0.0 for v in bin_sums]


def _track_response(track_name: str, chrId: str, start_value: int, end_value: int,
                    resolution: int, normalize: bool, bin_values: List[float]) -> dict:
    if normalize:
        bin_values = normalize_data(bin_values)
    return {
        "track_name": track_name,
        "chrId": chrId,
        "start_value": start_value,
        "end_value": end_value,
        "bin_size": resolution,
        "normalized": normalize,
        "tracks": {track_name: {"data": bin_values, "num_bins": len(bin_values)}},
    }


def _resolve_remote_url(url: str) -> str:
    """Follow ENCODE's @@download redirect to the signed S3 URL, which pyBigWig cannot do itself."""
    parsed = urlparse(url)
    if parsed.scheme != "https" or parsed.hostname not in REMOTE_TRACK_HOSTS:
        raise HTTPException(status_code=400, detail="Only https://www.encodeproject.org track URLs are supported")
    request = urllib.request.Request(url, headers={"Range": "bytes=0-0"})
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            return response.geturl()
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
        bin_values = get_binned_data(resolved, chrom, start, end, bin_size)
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"Could not read remote bigWig: {e}")

    with _remote_cache_lock:
        _remote_bins_cache[key] = bin_values
        _remote_bins_cache.move_to_end(key)
        while len(_remote_bins_cache) > REMOTE_CACHE_MAX:
            _remote_bins_cache.popitem(last=False)
    return bin_values


async def _save_upload(file: UploadFile, suffix: str) -> str:
    """Write an upload to a temporary file and return its path; the caller removes it."""
    with tempfile.NamedTemporaryFile(suffix=suffix, delete=False) as tmp:
        tmp.write(await file.read())
        return tmp.name


# Sync on purpose: FastAPI runs it in the threadpool, so the blocking remote read does not stall
# the event loop.
@router.get("/process-remote")
def process_remote_track(
    url: str = Query(..., description="ENCODE bigWig URL (https://www.encodeproject.org/...)"),
    chrId: str = Query(..., description="Chromosome ID (e.g., chr8)"),
    start_value: int = Query(..., description="Start position"),
    end_value: int = Query(..., description="End position"),
    track_name: str = Query(..., description="Display name for the track (e.g., Accession)"),
    resolution: int = Query(5000, description="Bin size in bp; must match the bead resolution"),
    normalize: bool = Query(False, description="Whether to normalize the data"),
):
    """Binned data for one region of a remote ENCODE bigWig."""
    if resolution <= 0:
        raise HTTPException(status_code=400, detail="resolution must be a positive integer")
    bin_values = _remote_binned_data(url, chrId, start_value, end_value, resolution)
    return _track_response(track_name, chrId, start_value, end_value, resolution, normalize, bin_values)


@router.post("/process-file")
async def process_track_file(
    chrId: str = Query(..., description="Chromosome ID (e.g., chr8)"),
    start_value: int = Query(..., description="Start position"),
    end_value: int = Query(..., description="End position"),
    track_name: str = Query(..., description="Display name for the track (e.g., Accession)"),
    resolution: int = Query(5000, description="Bin size in bp; must match the bead resolution"),
    normalize: bool = Query(False, description="Whether to normalize the data"),
    file: UploadFile = File(...),
):
    """Binned data for one region of an uploaded bigWig."""
    if file.filename and not file.filename.lower().endswith((".bigwig", ".bw")):
        raise HTTPException(status_code=400, detail="File must be a bigWig (.bigWig or .bw)")
    if resolution <= 0:
        raise HTTPException(status_code=400, detail="resolution must be a positive integer")
    try:
        tmp_path = await _save_upload(file, ".bigWig")
        try:
            bin_values = get_binned_data(tmp_path, chrId, start_value, end_value, resolution)
        finally:
            os.unlink(tmp_path)
        return _track_response(track_name, chrId, start_value, end_value, resolution, normalize, bin_values)
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


def _state_regions(
    segments: list,
    start_value: int,
    end_value: int,
    resolution: int,
    merge_gap_beads: int = MERGE_GAP_BEADS,
) -> list:
    """
    Regions one state forms on the beads, as dicts with:

    - beads: the beads of the region that carry the state, i.e. what an analysis should measure;
    - bin_start, bin_end: the representative bead where the region is drawn, the one whose bases
      the state covers most (ties go upstream).

    Segments range from 200 bp to tens of kb, so beads are scored by covered bases, not by the
    number of segments touching them.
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
    Bins CSV (CHROMHMM_CSV_HEADER) of a ChromHMM bigBed: one row per region of a state, giving its
    representative bead and the space-separated beads of the region. States are grouped by colour.
    """
    bb = pyBigWig.open(bb_path)
    try:
        if chrom not in bb.chroms():
            raise ValueError(f"Chromosome {chrom} not found in bigBed")
        entries = bb.entries(chrom, start_value, end_value) or []
    finally:
        bb.close()

    segments_by_rgb: Dict[str, list] = defaultdict(list)
    for entry in entries:
        fields = entry[2].split("\t") if len(entry) == 3 and entry[2] else []
        if len(fields) >= 6:
            segments_by_rgb[fields[5]].append({"start": int(entry[0]), "end": int(entry[1]), "state": fields[0]})

    state_rgb = {segment["state"]: rgb for rgb, segments in segments_by_rgb.items() for segment in segments}
    states_by_rgb: Dict[str, list] = defaultdict(list)
    for state, rgb in state_rgb.items():
        states_by_rgb[rgb].append(state)

    rows = []
    for rgb, states in states_by_rgb.items():
        base_states = {STATE_ALIASES.get(state, state) for state in states}
        label = next(iter(base_states)) if len(base_states) == 1 else ", ".join(sorted(base_states))
        for region in _state_regions(segments_by_rgb[rgb], start_value, end_value, resolution, merge_gap_beads):
            bin_start, bin_end = region["bin_start"], region["bin_end"]
            center = (bin_start + bin_end) // 2
            rows.append({
                "state": label,
                "rgb": rgb,
                "bin_start": bin_start,
                "bin_end": bin_end,
                "center": center,
                "bead_index": (center - start_value) // resolution,
                "length": bin_end - bin_start,
                "region_beads": " ".join(str(b) for b in region["beads"]),
            })

    rows.sort(key=lambda r: r["bead_index"])
    lines = [CHROMHMM_CSV_HEADER] + [
        f'{r["state"]},"{r["rgb"]}",{r["bin_start"]},{r["bin_end"]},{r["center"]},'
        f'{r["bead_index"]},{r["length"]},{r["region_beads"]}'
        for r in rows
    ]
    return "\n".join(lines)


@router.post("/process-chromhmm")
async def process_chromhmm_file(
    chrId: str = Query(..., description="Chromosome ID (e.g., chr8)"),
    start_value: int = Query(..., description="Start position"),
    end_value: int = Query(..., description="End position"),
    resolution: int = Query(5000, description="Bin size in bp; must match the bead resolution"),
    file: UploadFile = File(...),
):
    """Bins CSV (see _process_chromhmm_bigbed) for one region of an uploaded ChromHMM bigBed."""
    if file.filename and not file.filename.lower().endswith((".bigbed", ".bb")):
        raise HTTPException(status_code=400, detail="File must be a bigBed (.bigBed or .bb)")
    if resolution <= 0:
        raise HTTPException(status_code=400, detail="resolution must be a positive integer")
    try:
        tmp_path = await _save_upload(file, ".bigBed")
        try:
            return {"csv": _process_chromhmm_bigbed(tmp_path, chrId, start_value, end_value, resolution)}
        finally:
            os.unlink(tmp_path)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
