import io
from collections import Counter
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple, Type, TypeVar

import numpy as np
import scipy.sparse as sp
from fastapi import APIRouter, HTTPException, Query, Request
from pydantic import BaseModel, ValidationError
from scipy.cluster.hierarchy import fcluster, linkage
from scipy.spatial.distance import pdist, squareform

router = APIRouter()

DATA_DIR = Path(__file__).resolve().parents[3] / "Data" / "Example"

# Minimum structures that must put an enhancer in a combination of size k for its enrichment at k
# to count; below it, one or two structures decide the ratio exactly where it is largest.
# Swept in Scripts/structure_clustering_validation.ipynb, as are the subtype constants below.
MIN_ENRICHMENT_SUPPORT = 10

MIN_SAMPLES_FOR_CLUSTERING = 10
MIN_SUBTYPE_FRACTION = 0.05  # a subtype must hold at least this share of the samples
OUTLIER_FENCE_IQR = 3.0  # Tukey's (1977) "far out" fence
NULL_QUANTILE = 95.0  # a cut must beat this percentile of the silhouette the null reaches
# Fixed counts and seed, so a combination gets the same threshold and stability on every machine.
NULL_DRAWS = 200
# Share of a null's draws that must yield an admissible cut before a quantile is placed on them.
NULL_MIN_CUT_SHARE = 0.1
STABILITY_RESAMPLES = 100
STABILITY_FRACTION = 0.8
STABILITY_STABLE, STABILITY_BORDERLINE = 0.75, 0.60  # Hennig (2007) reading of the Jaccard
# Threshold when no null can be estimated: no cut is accepted. A fixed cut-off is no substitute,
# since structure-free data reaches a silhouette of 0.17 to 0.69 under this search.
NO_THRESHOLD = float("inf")
CALIBRATION_SEED = 20260917
_CALIBRATION_CACHE: Dict[Any, Dict[str, Any]] = {}
_CALIBRATION_CACHE_LIMIT = 256


class EnhancerBinData(BaseModel):
    start: int
    end: int
    center: int
    length: int


class EnhancerPromoterRequest(BaseModel):
    enhancer_bins: List[EnhancerBinData]


class CombinationStructureRequest(BaseModel):
    bead_ids: List[int]  # enhancer beads of the combination
    promoter_bead_indices: List[int]
    enhancer_indices: List[int]
    enhancer_bins: List[EnhancerBinData]


class SampleCorrelationRequest(BaseModel):
    sample_ids: Optional[List[int]] = None


ModelT = TypeVar("ModelT", bound=BaseModel)


def _load_distance_matrix(npz) -> np.ndarray:
    """Dense (structures x bead pairs) matrix of a CSR matrix stored as data/indices/indptr/shape."""
    return sp.csr_matrix((npz["data"], npz["indices"], npz["indptr"]), shape=npz["shape"]).toarray()


async def _read_request(request: Request, model: Type[ModelT]) -> Tuple[Optional[ModelT], Optional[np.ndarray]]:
    """
    Body and uploaded distance matrix of a request sent as JSON, or as multipart/form-data with a
    distance_matrix (.npz) file and a JSON "body" field.
    """
    distances = None
    if "multipart/form-data" in request.headers.get("content-type", ""):
        form = await request.form()
        upload = form.get("distance_matrix")
        if upload is not None and hasattr(upload, "read"):
            with np.load(io.BytesIO(await upload.read())) as npz:
                distances = _load_distance_matrix(npz)
        raw_body = form.get("body")
    else:
        raw_body = await request.body()
    if not raw_body:
        return None, distances
    try:
        return model.model_validate_json(raw_body), distances
    except ValidationError as e:
        raise HTTPException(status_code=422, detail=str(e))


def _example_distance_matrix(cell_line: str, chrId: str, start_value: int, end_value: int) -> np.ndarray:
    filename = f"{cell_line}_{chrId}_{start_value}_{end_value}_converted_distance.npz"
    path = DATA_DIR / filename
    if not path.exists():
        raise HTTPException(
            status_code=404,
            detail=f"Distance data file not found: {filename}. "
                   "For upload mode, please provide distance_matrix in the request.",
        )
    with np.load(path) as npz:
        return _load_distance_matrix(npz)


def _selected_bins(enhancer_bins: List[EnhancerBinData], enhancer_indices: List[int]) -> List[Dict[str, Any]]:
    selected = [enhancer_bins[i].model_dump() for i in enhancer_indices if i < len(enhancer_bins)]
    if not selected:
        raise HTTPException(status_code=400, detail="Invalid enhancer indices")
    return selected


def _promoter_bead(promoter_bead_indices: List[int]) -> int:
    if not promoter_bead_indices:
        raise HTTPException(status_code=400, detail="promoter_bead_indices must not be empty")
    return int(promoter_bead_indices[0])


def _pair_columns(n_beads: int) -> Dict[tuple, int]:
    """Column of every bead pair (i < j) in the condensed distance matrix."""
    columns, col = {}, 0
    for i in range(n_beads):
        for j in range(i + 1, n_beads):
            columns[(i, j)] = col
            col += 1
    return columns


def _bead_distance(distances: np.ndarray, pair_to_col: Dict[tuple, int],
                   bead_a: int, bead_b: int) -> np.ndarray:
    """Per structure, the distance between two beads."""
    if bead_a == bead_b:
        return np.zeros(distances.shape[0])
    return distances[:, pair_to_col[(min(bead_a, bead_b), max(bead_a, bead_b))]]


def _expected_contact_rate(distances: np.ndarray, pair_to_col: Dict[tuple, int], n_beads: int,
                           offset: int, threshold: float) -> float:
    """
    Share of bead pairs this far apart along the chain, over all structures, that lie within the
    threshold: the contact rate that genomic separation alone explains.
    """
    separation = abs(offset)
    hits = cases = 0
    for anchor in range(n_beads - separation):
        close = _bead_distance(distances, pair_to_col, anchor, anchor + separation) <= threshold
        hits += int(close.sum())
        cases += close.size
    return hits / cases if cases else 0.0


def _enhancer_candidates(selected_bins: List[Dict[str, Any]], start_value: int, resolution: int,
                         n_beads: int, target_index: int, distances: np.ndarray,
                         pair_to_col: Dict[tuple, int], threshold: float) -> List[Dict[str, Any]]:
    """
    The selected enhancers whose bead is not the promoter's, each a dict with:

    - idx: position among the selected bins;
    - bead_index: the bead the enhancer is measured on;
    - ep: per structure, its distance to the promoter;
    - separation, contact_rate, expected_contact_rate: distance along the chain, share of
      structures in contact, and the share at that separation (see _expected_contact_rate);
    - chain_bound: the expected rate is 1, so chain connectivity alone keeps the bead in contact.
      Such an enhancer is left out of the proximity test, where it would join every combination.
    """
    expected_for: Dict[int, float] = {}
    candidates = []
    for idx, bin_data in enumerate(selected_bins):
        bead_index = int((bin_data["center"] - start_value) // resolution)
        if not 0 <= bead_index < n_beads or bead_index == target_index:
            continue
        ep = _bead_distance(distances, pair_to_col, target_index, bead_index)
        separation = abs(bead_index - target_index)
        if separation not in expected_for:
            expected_for[separation] = _expected_contact_rate(
                distances, pair_to_col, n_beads, separation, threshold)
        expected = expected_for[separation]
        candidates.append({
            "idx": idx,
            "bead_index": bead_index,
            "ep": ep,
            "separation": separation,
            "contact_rate": float((ep <= threshold).mean()),
            "expected_contact_rate": expected,
            "chain_bound": bool(expected >= 1.0),
        })
    return candidates


def _size_enrichment(proximal: np.ndarray) -> Dict[str, Any]:
    """
    How each enhancer's contacts spread over k, the number of enhancers in contact in the same
    structure, relative to the average enhancer. proximal is structures x enhancers. Returns:

    - sizes: the values of k that occur;
    - counts[e, j]: structures in which e is in contact and k == sizes[j];
    - support[e]: structures in which e is in contact at all;
    - baseline[j]: share of k == sizes[j], averaged over the enhancers in contact at least once
      (counting the others as zero would inflate every enrichment by the same factor);
    - enrichment[e, j]: e's own share of k == sizes[j] divided by the baseline;
    - k_per_structure: k of every structure.
    """
    k_per_structure = proximal.sum(axis=1)
    sizes = sorted(int(k) for k in np.unique(k_per_structure) if k > 0)
    counts = np.array([[int((proximal[:, e] & (k_per_structure == k)).sum()) for k in sizes]
                       for e in range(proximal.shape[1])],
                      dtype=float).reshape(proximal.shape[1], len(sizes))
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
    Per enhancer, the size k it is most enriched at among the sizes at least min_support of its
    structures support, or None. Without the floor, the rarest sizes win on a single structure.
    """
    result = []
    for counts, enrichment in zip(sizes["counts"], sizes["enrichment"]):
        supported = [j for j in range(len(sizes["sizes"])) if counts[j] >= min_support]
        result.append(sizes["sizes"][max(supported, key=lambda j: enrichment[j])]
                      if supported else None)
    return result


def _rank_samples_by_pearson(distances: np.ndarray,
                             sample_ids: Optional[List[int]] = None) -> List[Dict[str, Any]]:
    """Samples sorted by the Pearson correlation of their distance vector with the average one."""
    matrix = np.asarray(distances, dtype=np.float64)
    n_samples, n_features = matrix.shape
    if n_samples < 2 or n_features < 2:
        raise HTTPException(status_code=400,
                            detail=f"Distance matrix too small for correlation: shape={matrix.shape}")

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
    return [{"rank": rank, "sample_id": int(ids[i]), "pearson": float(pearson_scores[i])}
            for rank, i in enumerate(order, start=1)]


@router.post("/sample-correlation-ranking")
async def sample_correlation_ranking(
    request: Request,
    cell_line: str = Query(..., description="Cell line name (e.g., Calu3)"),
    chrId: str = Query(..., description="Chromosome ID (e.g., chr8)"),
    start_value: int = Query(..., description="Start position (e.g., 127200000)"),
    end_value: int = Query(..., description="End position (e.g., 127750000)"),
):
    """
    Samples ranked by Pearson(sample distance vector, average distance vector). Upload mode sends
    the matrix as multipart/form-data with an optional body {"sample_ids": [...]}; otherwise the
    example matrix of the region is used.
    """
    try:
        body, distances = await _read_request(request, SampleCorrelationRequest)
        if distances is None:
            distances = _example_distance_matrix(cell_line, chrId, start_value, end_value)
        ranked = _rank_samples_by_pearson(distances, body.sample_ids if body else None)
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
    enhancer_indices: List[int] = Query(..., description="Indices of the selected enhancer bins"),
    promoter_bead_indices: List[int] = Query(..., description="Promoter bead indices; the first is used"),
    resolution: int = Query(5000, description="Genomic resolution in bp (default: 5000)"),
    regulation_threshold: float = Query(114.292, description="Distance threshold for regulation (default: 114.292)"),
    min_support: int = Query(MIN_ENRICHMENT_SUPPORT, ge=1, description="Minimum structures supporting a "
                             "combination size for it to count toward an enhancer's enrichment (default: 10)"),
):
    """
    Per selected enhancer, its enrichment over combination sizes; across all structures, the
    combinations of enhancers in contact with the promoter. Body: {"enhancer_bins": [...]}, sent
    as JSON or, with an uploaded distance matrix, as multipart/form-data.
    """
    try:
        body, distances = await _read_request(request, EnhancerPromoterRequest)
        if body is None:
            raise HTTPException(status_code=400, detail="Request body is required")
        if distances is None:
            distances = _example_distance_matrix(cell_line, chrId, start_value, end_value)

        n_beads = (end_value - start_value) // resolution
        target_index = _promoter_bead(promoter_bead_indices)
        total_samples = distances.shape[0]
        candidates = _enhancer_candidates(
            _selected_bins(body.enhancer_bins, enhancer_indices), start_value, resolution, n_beads,
            target_index, distances, _pair_columns(n_beads), regulation_threshold)
        if not candidates:
            return {"beads": [], "significant_combinations": [], "target_index": target_index}

        # Chain-bound enhancers are reported but not tested: they would join every combination.
        tested = [c for c in candidates if not c["chain_bound"]]
        # One row per structure, one column per tested enhancer
        proximal = (np.column_stack([c["ep"] for c in tested]) <= regulation_threshold
                    if tested else np.zeros((total_samples, 0), dtype=bool))
        sizes = _size_enrichment(proximal)
        k_per_structure = sizes["k_per_structure"]
        structures_per_k = Counter(int(k) for k in k_per_structure if k > 0)
        column_of = {c["idx"]: col for col, c in enumerate(tested)}
        k_star = _most_enriched_sizes(sizes, min_support)
        # A structure's combination is the exact set of tested enhancers in contact
        combination_counts = Counter(
            tuple(int(i) for i in np.flatnonzero(row)) for row in proximal[k_per_structure > 0])

        beads = []
        for c in candidates:
            col = column_of.get(c["idx"])  # None for a chain-bound enhancer
            beads.append({
                "bead_id": c["bead_index"],
                "enrichment": ({} if col is None else
                               {str(k): float(v) for k, v in zip(sizes["sizes"], sizes["enrichment"][col])}),
                "total_active_events": 0 if col is None else int(sizes["support"][col]),
                # Most enriched size among those with enough supporting structures, else None
                "k_star": None if col is None else k_star[col],
                "low_support": col is None or k_star[col] is None,
                "bead_separation": c["separation"],
                "contact_rate": c["contact_rate"],
                "expected_contact_rate": c["expected_contact_rate"],
                "chain_bound": c["chain_bound"],
            })

        combinations = sorted(
            ({
                "bead_ids": [tested[i]["bead_index"] for i in combo],
                "count": count,
                "k_category_total": structures_per_k[len(combo)],
                "proportion": count / structures_per_k[len(combo)],
                "global_percentage": count / total_samples * 100,
                "k": len(combo),
            } for combo, count in combination_counts.items()),
            key=lambda c: (c["k"], -c["global_percentage"]),
        )
        return {
            "beads": beads,
            "significant_combinations": combinations,
            "target_index": target_index,
            "total_samples": total_samples,
            "min_support": min_support,
        }
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


def _pairwise_features(ep: np.ndarray, ee: np.ndarray) -> np.ndarray:
    """
    Geometry of one combination for a block of samples: every enhancer-promoter distance, then
    every enhancer-enhancer distance.

    Samples of a combination share its enhancer set, so each column keeps its identity; summary
    statistics would not ("A close, B far" and "A far, B close" have the same order statistics).
    Shared with the permutation null so the two cannot drift apart.
    """
    return np.hstack([ep, ee])


def _standardize(features: np.ndarray) -> np.ndarray:
    spread = features.std(axis=0)
    return (features - features.mean(axis=0)) / np.where(spread < 1e-10, 1.0, spread)


def _block_weights(features: np.ndarray, n_ep: int) -> np.ndarray:
    """
    Column weights giving the enhancer-promoter and enhancer-enhancer blocks equal total weight;
    otherwise the k(k-1)/2 EE columns would outweigh the k EP columns as k grows. Constant columns
    carry no information and get no weight.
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
    Euclidean distance on block-weighted features (n_ep leading EP columns), scaled so the
    largest distance is 1.

    The distances keep their physical units instead of being standardized per column: a subtype
    that moves a few distances inflates their spread by its own displacement, so dividing by
    that spread caps how far it can separate, however far it moves.
    """
    embedded = features * _block_weights(features, n_ep)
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
    Samples whose (m-1)-th nearest neighbour lies beyond the far-out fence (Q3 + OUTLIER_FENCE_IQR
    * IQR): a member of the smallest admissible subtype of m samples must reach m-1 companions.
    Rank 0 of each row is the sample itself, so rank m-1 is its (m-1)-th neighbour.
    """
    neighbour_rank = min(min_subtype_size - 1, dist.shape[0] - 1)
    knn_dist = np.partition(dist, neighbour_rank, axis=1)[:, neighbour_rank]
    q1, q3 = np.percentile(knn_dist, [25, 75])
    return knn_dist > q3 + OUTLIER_FENCE_IQR * (q3 - q1)


def _best_cut(dist: np.ndarray, min_subtype_size: int) -> Optional[tuple]:
    """
    Highest-silhouette average-linkage cut with at least two groups of min_subtype_size or above,
    as (labels, silhouette, candidates), or None if no cut is admissible.

    Smaller groups are set aside (label 0) and left out of the silhouette; otherwise one remote
    sample splitting off first would end the search before the real split is reached. Cuts of one
    tree are nested, so the set-aside samples only accumulate with k, and the search stops once
    they are enough to form a subtype of their own.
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
        small = cut_sizes < min_subtype_size
        if cut_sizes[small].sum() >= min_subtype_size:
            break
        if (~small).sum() < 2:
            continue
        kept = np.flatnonzero(~np.isin(cut, cut_labels[small]))
        labels = np.zeros(n, dtype=int)
        labels[kept] = np.unique(cut[kept], return_inverse=True)[1] + 1
        silhouette = _silhouette_samples(dist[np.ix_(kept, kept)], labels[kept]).mean()
        candidates.append((k, float(silhouette), labels))
    if not candidates:
        return None
    best = max(candidates, key=lambda c: c[1])
    return best[2], best[1], [{"k": k, "silhouette": s} for k, s, _ in candidates]


def _select_subtypes(dist: np.ndarray, min_cluster_size: int,
                     silhouette_threshold: float) -> Dict[str, Any]:
    """
    Split one combination's samples into outliers and subtypes, in that order.

    With m = max(min_cluster_size, MIN_SUBTYPE_FRACTION * n), outliers are flagged first (see
    _flag_outliers), since one remote sample would otherwise take the first cut. The remaining
    samples are then cut at the best silhouette (_best_cut), kept only above silhouette_threshold,
    the threshold _null_threshold calibrated for this combination; the samples the accepted cut
    sets aside become outliers too.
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
        outlier_mask[inliers[cut == 0]] = True
        result["has_substructure"] = True
    return result


def _null_quantile(draw_one, n_ep: int, min_subtype_size: int, draws: int = NULL_DRAWS):
    """
    NULL_QUANTILE of the best silhouette reached on structure-free draws from draw_one(), as
    (quantile or None, draws, draws with an admissible cut). Each draw runs the whole selection,
    so the quantile absorbs the optimism of maximising over k.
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
    Silhouette threshold for one combination: the stricter NULL_QUANTILE of two structure-free
    references, each covering a hole in the other.

    - unimodal: a Gaussian with the covariance of the features; is the cut
      real multimodality or a slice through one elongated cloud?
    - independent_contacts: every distance column permuted independently, keeping each marginal
      and its heavy quantisation; do the subtypes reflect contacts that vary together? Duplicate
      samples alone drive the silhouette to 1.0, and only this null reproduces them.

    A single distance column (a one-enhancer combination) gets NO_THRESHOLD without drawing:
    permuting it merely reorders the samples, and the Gaussian alone never reproduces its
    quantisation, so every run of identical distances would pass as a subtype. The threshold is
    also NO_THRESHOLD when neither null yields enough cuts (the samples collapse onto one
    geometry).
    """
    features = _pairwise_features(ep_block, ee_block)
    if features.shape[1] < 2:
        return {"silhouette_threshold": NO_THRESHOLD, "calibrated": False,
                "null_quantiles": {}, "null_draws": {}, "null_cuts_found": {}}
    n, n_ep = features.shape[0], ep_block.shape[1]
    min_subtype_size = max(min_cluster_size, int(np.ceil(MIN_SUBTYPE_FRACTION * n)))
    rng = np.random.default_rng(CALIBRATION_SEED)

    covariance = np.atleast_2d(np.cov(features, rowvar=False))
    eigenvalues, eigenvectors = np.linalg.eigh(covariance)
    factor = eigenvectors @ np.diag(np.sqrt(np.clip(eigenvalues, 0.0, None)))

    def unimodal():
        return rng.standard_normal(features.shape) @ factor.T

    def shuffled(block):
        return np.column_stack([rng.permutation(block[:, j]) for j in range(block.shape[1])])

    def independent_contacts():
        return _pairwise_features(shuffled(ep_block), shuffled(ee_block))

    quantiles, drawn, cuts = {}, {}, {}
    for name, sampler in (("unimodal", unimodal), ("independent_contacts", independent_contacts)):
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
    Cluster-wise Jaccard stability (Hennig 2007) of each subtype.

    Each resample reruns outlier removal and cut selection on a subsample drawn without
    replacement (duplicates would sit at distance zero and inflate the silhouette), with the
    calibrated threshold held fixed; every subtype is scored against its best match.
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
        # A resample without an accepted cut dissolves every subtype, so they all score 0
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
    min_cluster_size: int = Query(3, ge=2, description="Minimum subtype size; the effective minimum is "
                                  "max(this, 5% of samples) (default: 3)"),
):
    """
    Recurring configurations of the structures that realise one enhancer combination: outliers,
    subtypes and their resampling stability. The silhouette threshold is calibrated against the
    combination's own null; calibration and stability are cached, so the first call on a large
    combination is the slow one.
    """
    try:
        body, distances = await _read_request(request, CombinationStructureRequest)
        if body is None:
            raise HTTPException(status_code=400, detail="Request body is required")
        if distances is None:
            distances = _example_distance_matrix(cell_line, chrId, start_value, end_value)

        bead_ids = body.bead_ids
        n_beads = (end_value - start_value) // resolution
        target_index = _promoter_bead(body.promoter_bead_indices)
        pair_to_col = _pair_columns(n_beads)
        # Same candidates as the enhancer-promoter analysis, so a combination holds the same structures
        candidates = _enhancer_candidates(
            _selected_bins(body.enhancer_bins, body.enhancer_indices), start_value, resolution,
            n_beads, target_index, distances, pair_to_col, regulation_threshold)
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
                detail="The combination contains a bead whose contact with the promoter is fixed by "
                       "chain connectivity; such beads are not part of any combination."
            )

        # Structures in which exactly this set of tested enhancers is in contact
        member_idx = {c["idx"] for c in members}
        in_combo = np.ones(distances.shape[0], dtype=bool)
        for c in candidates:
            if c["chain_bound"]:
                continue
            close = c["ep"] <= regulation_threshold
            in_combo &= close if c["idx"] in member_idx else ~close
        sample_indices_in_combo = [int(i) for i in np.flatnonzero(in_combo)]
        n_samples = len(sample_indices_in_combo)

        # Every enhancer-promoter distance, then every enhancer-enhancer distance; all structures
        # here realise the same enhancer set, so the columns line up.
        ep_block = np.column_stack([c["ep"][in_combo] for c in members]).reshape(n_samples, -1)
        ee_columns = [
            _bead_distance(distances, pair_to_col, a["bead_index"], b["bead_index"])[in_combo]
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
                "total_samples_in_dataset": distances.shape[0],
            }

        geo_mean = np.mean(geo_matrix, axis=0)
        geo_std = np.std(geo_matrix, axis=0)
        geo_dists_norm = _structure_distance(geo_matrix, n_ep)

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

        # Silhouette says the groups are separated in this sample; stability says they would
        # recur in another, which is what calling them recurring configurations claims.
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
            # Quantised distances make many samples tie for medoid; the lowest index wins, so the
            # pick is reproducible but still only one of several identical geometries.
            sums = sub_dists.sum(axis=1)
            tied = np.flatnonzero(np.isclose(sums, sums.min()))
            score = stability[subtype_id - 1]
            subtype_info.append({
                "subtype_id": subtype_id,
                "sample_count": int(len(local_indices)),
                "sample_indices": [int(sample_indices_in_combo[i]) for i in local_indices],
                "medoid_sample_index": int(sample_indices_in_combo[local_indices[int(tied[0])]]),
                "medoid_tied_candidates": int(len(tied)),
                "stability": None if score is None else round(float(score), 4),
                "stability_label": _stability_label(score),
            })

        return {
            "success": True,
            "bead_ids": bead_ids,
            "sample_count": n_samples,
            "sample_indices": sample_indices_in_combo[:100],
            # Mean and spread of each pairwise distance: n_ep enhancer-promoter distances, then
            # the enhancer-enhancer distances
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
            "total_samples_in_dataset": distances.shape[0],
        }
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
