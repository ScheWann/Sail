import { useEffect, useLayoutEffect, useState, useRef, useMemo, useCallback } from "react";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { OrbitControls, Html } from "@react-three/drei";
import * as THREE from "three";
import { ConvexGeometry } from "three/examples/jsm/geometries/ConvexGeometry.js";
import { Select, Switch, Button, Tooltip, Popover, Checkbox, message, Modal, Table, Dropdown, Input, Space, Spin, Tag, ConfigProvider, Tree, Slider } from "antd";
import type { MenuProps } from "antd";
import type { TreeDataNode } from "antd";
import { UnorderedListOutlined, FilterOutlined, SearchOutlined, DownOutlined, FileSearchOutlined, CheckOutlined, LoadingOutlined, CloseOutlined, DatabaseOutlined, UploadOutlined, DeleteOutlined, ProfileOutlined, HeatMapOutlined } from "@ant-design/icons";
import apiClient, {
    type SampleData,
    type TracksBinnedDataResponse,
    type Gene,
    type EnhancerBin,
    type EnhancerPromoterAnalysisResponse,
    type SignificantCombination,
    type BeadEnrichmentData,
    type CombinationStructureAnalysisResponse,
} from "../api/client";
import { useLoading } from "../contexts/LoadingContext";
import { buildEncodeTrackUrl, clearCachedTrackFiles } from "../utils/trackIndexedDB";
import { getUploadSession, getAllUploadSessions, deleteUploadSession } from "../utils/uploadIndexedDB";
import { useNavigate, useSearchParams } from "react-router-dom";
import { EXAMPLE_DATA_OPTIONS, parseExampleDataOption } from "../utils/exampleData";
import UploadModal from "./UploadModal";
import { computeBestView, type Vec3 } from "../utils/bestView";
import type { OrbitControls as OrbitControlsImpl } from "three-stdlib";

// Regulation distance threshold τ for the bundled example data (80 + 34.292, see enhancer_process.ipynb)
const EXAMPLE_REGULATION_THRESHOLD = 114.292;


interface ChromosomeViewerProps {
    sessionId?: string;
    resolution?: number;
    cellLine?: string;
    chrId?: string;
    startValue?: number;
    endValue?: number;
    sampleId?: number;
    trackNames?: string[];
    normalize?: boolean;
}

interface BeadData {
    position: [number, number, number];
    trackValues: number[];
    sampleData: SampleData;
}

interface ChromHMMBin {
    state: string;
    rgb: string;
    bin_start: number;
    bin_end: number;
    center: number;
    bead_index: number;
    length: number;
    /** Beads of the region this row stands for; the row itself is its representative bead. */
    region_beads?: number[];
}

interface RankedSampleEntry {
    sampleId: number;
    pearson: number | null;
}

// Color palette for different track regions

// Preset formulas for MUST/NOT boxes
const PRESET_FORMULAS = [
    { key: 'active_promoter', label: 'Active Promoter', formula: 'DNase ∩ H3K4me3 ∩ H3K27ac', must: ['DNase', 'H3K4me3', 'H3K27ac'], not: [] },
    { key: 'active_enhancer', label: 'Active Enhancer', formula: 'DNase ∩ H3K4me1 ∩ H3K27ac', must: ['DNase', 'H3K4me1', 'H3K27ac'], not: [] },
    { key: 'poised_enhancer', label: 'Poised Enhancer', formula: 'H3K4me1 \\ H3K27ac', must: ['H3K4me1'], not: ['H3K27ac'] },
] as const;

type FormulaItem = { key: string; label: string; formula: string; must: string[]; not: string[] };

function getTrackNameForFormula(track: { id?: string; name?: string; Target?: string; AssayType?: string }): string {
    return track.Target || track.AssayType || track.name || track.id || '';
}

function findTrackIdByName(tracks: { id: string; name?: string; Target?: string; AssayType?: string }[], name: string): string | null {
    const n = name.toLowerCase();
    const t = tracks.find(t =>
        (t.name && t.name.toLowerCase() === n) ||
        (t.Target && t.Target.toLowerCase().includes(n)) ||
        (t.AssayType && t.AssayType.toLowerCase().includes(n))
    );
    return t ? t.id : null;
}

/** Top-right control column width; bead-distance heatmap outer box matches this. */
const VIEWER_RIGHT_PANEL_WIDTH_PX = 250;
// Sample comparison drawer width as a share of the viewer, user-resizable between these bounds
const COMPARISON_MIN_WIDTH_PCT = 30;
const COMPARISON_MAX_WIDTH_PCT = 50;
/**
 * Resize options for the comparison canvases. r3f drives its ResizeObserver through
 * debounce.scroll (50ms by default, trailing and self-resetting), so a continuous drag of the
 * drawer edge never settles long enough to fire and the scene lurches between pauses. 0 turns
 * the debounce off so the canvas tracks the drawer live.
 */
const COMPARISON_CANVAS_RESIZE = { scroll: true, debounce: { scroll: 0, resize: 0 } };
/** Stable stand-in for an omitted optional callback. */
const NOOP = () => { };
/**
 * r3f raycasts every object carrying an event handler on each pointer event, and a bead keeps
 * its onClick even when hover is suppressed - so rotating was intersecting every mesh on every
 * mousemove. SKIP_RAYCAST takes a mesh out of the test without detaching its handlers.
 */
const SKIP_RAYCAST = () => { };
// Pointer travel (px) that turns a press into an orbit drag. Below it the press is a click: beads
// stay pickable and the release selects; past it hover is dropped and the release click is eaten.
const DRAG_THRESHOLD_PX = 4;
// Filter Combinations popover: half its fully expanded height (list capped at 300px), i.e. how far
// above its button's centre the popover's top edge is pinned.
const K_POPOVER_ANCHOR_PX = 184;
// Half the height of the (size="small") Filter Combinations button the popover hangs off.
const K_POPOVER_BUTTON_HALF_PX = 12;
const MESH_RAYCAST = THREE.Mesh.prototype.raycast;
const INSTANCED_MESH_RAYCAST = THREE.InstancedMesh.prototype.raycast;

// Bead appearance. Radius and colour vary per bead and ride along as instance attributes, and
// nothing varies at the material level, so every bead fits into a single instanced draw call.
const BEAD_BASE_RADIUS = 3.5;
const BEAD_ENLARGED_RADIUS = BEAD_BASE_RADIUS * 3;
const BEAD_COLOR_DEFAULT = "#FFFFFF";
const BEAD_COLOR_HIGHLIGHT = "#D8A865"; // selected, hovered, or enhancer
const BEAD_COLOR_GENE = "#ff4d6d";      // gene / TSS (promoter)
const BEAD_COLOR_CHROMHMM = "#0077b6";
/**
 * Threshold for treating the camera as still. Same value three's own OrbitControls uses to decide
 * whether a change is worth reporting, so "moving" here means exactly what it means there.
 */
const CAMERA_REST_EPS = 0.000001;
// Room kept around each bead when framing the structure: enlarged beads plus the track ribbons
// (bead radius + up to maxRadarRadius) drawn around them.
const BEST_VIEW_MARGIN = BEAD_ENLARGED_RADIUS + 20;
// Entrance of a newly loaded structure: fade the canvas in while the camera settles from a little
// further out. A double-click reset glides from wherever the camera is instead of jumping.
const APPEAR_DURATION_MS = 800;
const APPEAR_DOLLY_FACTOR = 1.18;
const RESET_DURATION_MS = 600;
const easeOutCubic = (t: number) => 1 - (1 - t) ** 3;

interface CameraFlight {
    start: number;
    duration: number;
    fromTarget: THREE.Vector3;
    toTarget: THREE.Vector3;
    fromDir: THREE.Vector3;
    rotation: THREE.Quaternion; // fromDir -> toDir
    fromDistance: number;
    toDistance: number;
    fromUp: THREE.Vector3;
    toUp: THREE.Vector3;
}

function prefersReducedMotion() {
    return typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}
/** Frames to keep painting after the camera settles, so the resting pose is definitely shown. */
const CAMERA_REST_FRAMES = 2;
const BEAD_OPAQUE_OPACITY = 0.9;
/** Canvas side length so heatmap container (1px border + 6px padding each side) equals {@link VIEWER_RIGHT_PANEL_WIDTH_PX}. */
const BEAD_DISTANCE_HEATMAP_SIZE_PX = VIEWER_RIGHT_PANEL_WIDTH_PX - (1 + 6) * 2;

const TRACK_COLORS = [
    "#ff6b6b", // Red
    "#45b7d1", // Blue
    "#4daf4a", // Green
    "#6c5ce7", // Purple
    "#f3722c", // Orange
    "#f9ca24", // Yellow
        
    // Extra colors:
    "#ff9ff3", // Pink
    "#a29bfe", // Lavender
    "#00d2d3", // Teal
    "#54a0ff", // Light Blue
];

// const TRACK_COLORS = [
//     "#e41a1c",  // Red
//     "#377eb8",  // Blue
//     "#4daf4a",  // Green
//     "#984ea3",  // Purple
//     "#ff7f00",  // Orange
//     "#ffff33",  // Yellow

//     // Extra colors
//     "#ff9ff3", // Pink
//     "#a29bfe", // Lavender
//     "#00d2d3", // Teal
//     "#54a0ff", // Light Blue
// ];

/** Ribbon color on the 3D chromosome when showing formula score (tracks in must/not boxes). */
const FORMULA_PIPELINE_TRACK_COLOR = "#ff6b6b";

const EXAMPLE_RANKED_SAMPLE_FILES: Record<string, string> = {
    calu3: "Calu3_pearson_ranked_samples.csv",
    gm12878: "GM12878_pearson_ranked_samples.csv",
    monocytes: "Monocytes_pearson_ranked_samples.csv",
};

// Sample rows under a combination use keys "combo-{idx}-subtype-{stIdx}" (the subtype's medoid)
// or "combo-{idx}-outlier-{sampleId}" (an outlier sample).
function resolveCombinationSampleKey(
    key: string,
    structures: Record<string, CombinationStructureAnalysisResponse | null>
): { comboIdx: number; sampleId: number; isOutlier: boolean } | null {
    const match = key.match(/^combo-(\d+)-(subtype|outlier)-(\d+)$/);
    if (!match) return null;
    const comboIdx = parseInt(match[1]);
    const structure = structures[`combo-${comboIdx}`];
    if (!structure?.success) return null;
    const value = parseInt(match[3]);
    if (match[2] === "outlier") {
        return structure.outlier_sample_indices?.includes(value) ? { comboIdx, sampleId: value, isOutlier: true } : null;
    }
    const subtype = structure.subtypes?.[value];
    return subtype ? { comboIdx, sampleId: subtype.medoid_sample_index, isOutlier: false } : null;
}

function OutlierTag() {
    return (
        <span style={{
            fontSize: "9px",
            lineHeight: "14px",
            padding: "0 4px",
            borderRadius: "3px",
            color: "#fbbf24",
            border: "1px solid rgba(251, 191, 36, 0.6)",
            flexShrink: 0,
        }}>
            Outlier
        </span>
    );
}

// How far a subtype survives 80% subsampling of its combination. Shown on every subtype of a
// combination that was split, so an unstable one is not read as a finding.
const STABILITY_TAGS: Record<string, { text: string; color: string; border: string; meaning: string }> = {
    stable: { text: "Stable", color: "#4ade80", border: "rgba(74, 222, 128, 0.6)", meaning: "reappears when the structures are resampled" },
    borderline: { text: "Borderline", color: "#fbbf24", border: "rgba(251, 191, 36, 0.6)", meaning: "a pattern, but its members change when the structures are resampled" },
    unstable: { text: "Unstable", color: "#f87171", border: "rgba(248, 113, 113, 0.6)", meaning: "does not reappear when the structures are resampled; not to be interpreted" },
};

function StabilityTag({ label, score }: { label?: string; score?: number | null }) {
    const tag = label ? STABILITY_TAGS[label] : undefined;
    if (!tag) return null;
    return (
        <span
            title={`Stability ${score != null ? score.toFixed(2) : ""}: ${tag.meaning}`}
            style={{
                fontSize: "9px",
                lineHeight: "14px",
                padding: "0 4px",
                borderRadius: "3px",
                color: tag.color,
                border: `1px solid ${tag.border}`,
                flexShrink: 0,
            }}
        >
            {tag.text}
        </span>
    );
}

function getTrackColor(_trackName: string | undefined, index: number): string {
    return TRACK_COLORS[index % TRACK_COLORS.length];
}

// ----- Formula score (track_extraction.ipynb: log2->robust_z->sigmoid) -----
/**
 * Robust z-score, or null for a track that is constant over the region.
 *
 * The MAD is zero whenever more than half of the bins share one value, which is the normal case
 * for a sparse track (a few peaks over a flat background). Dividing by it then saturates every
 * peak to the same score, so the scale falls back to the mean absolute deviation, which is zero
 * only if the track is constant. A constant track has no scale at all and is left to the caller.
 */
function robustZ(x: number[]): number[] | null {
    const arr = x.map(v => Number.isFinite(v) ? v : 0);
    if (arr.length === 0) return null;
    const med = percentile(arr, 50);
    const absDev = arr.map(v => Math.abs(v - med));
    let scale = percentile(absDev, 50);
    if (scale < ROBUST_SCALE_FLOOR) scale = absDev.reduce((sum, v) => sum + v, 0) / absDev.length;
    if (scale < ROBUST_SCALE_FLOOR) return null;
    return arr.map(v => (v - med) / scale);
}
const ROBUST_SCALE_FLOOR = 1e-8;
function percentile(arr: number[], p: number): number {
    const a = [...arr].filter(v => Number.isFinite(v)).sort((x, y) => x - y);
    if (a.length === 0) return 0;
    const idx = (p / 100) * (a.length - 1);
    const lo = Math.floor(idx), hi = Math.ceil(idx);
    return lo === hi ? a[lo] : a[lo] + (idx - lo) * (a[hi] - a[lo]);
}
function sigmoid(z: number[]): number[] {
    return z.map(v => {
        const c = Math.max(-60, Math.min(60, v));
        return 1 / (1 + Math.exp(-c));
    });
}
/** Relative signal score per bin, or null for a track that is constant over the region. */
function processTrackToS(raw: number[], clampNegativeToZero = true): number[] | null {
    let x = raw.map(v => (Number.isFinite(v) ? v : 0));
    if (clampNegativeToZero) x = x.map(v => Math.max(0, v));
    const xLog = x.map(v => Math.log2(v + 1));
    const z = robustZ(xLog);
    if (z == null) return null;
    return sigmoid(z);
}
/**
 * Compute formula score: Π s(must) * Π (1-s(not)), using raw track data (tracks_data.json).
 *
 * A track that is constant over the region ranks no bin above another, so it cannot say where
 * a signal is enriched or depleted. It is left out of the product and returned in `excluded`:
 * any fixed score would be wrong on one side, since 0 reads as "enriched nowhere" under must
 * but as "depleted everywhere" under not. With every track excluded there is no score.
 */
function computeFormulaScore(
    trackRaw: Record<string, number[]>,
    must: string[],
    not: string[],
): { score: number[] | null; excluded: string[] } {
    const used = [...new Set([...must, ...not])];
    if (used.length === 0) return { score: null, excluded: [] };
    const missing = used.filter(k => !trackRaw[k] || trackRaw[k].length === 0);
    if (missing.length > 0) return { score: null, excluded: [] };
    const len = trackRaw[used[0]].length;
    if (used.some(k => trackRaw[k].length !== len)) return { score: null, excluded: [] };
    const sByTrack: Record<string, number[]> = {};
    const excluded: string[] = [];
    for (const k of used) {
        const s = processTrackToS(trackRaw[k], true);
        if (s == null) excluded.push(k);
        else sByTrack[k] = s;
    }
    if (excluded.length === used.length) return { score: null, excluded };
    const score = Array.from({ length: len }, (_, i) => {
        let v = 1;
        for (const k of must) if (sByTrack[k]) v *= sByTrack[k][i];
        for (const k of not) if (sByTrack[k]) v *= 1 - sByTrack[k][i];
        return v;
    });
    return { score, excluded };
}

// Helper function to match beads to track data
function matchBeadsToTracks(
    sampleData: SampleData[],
    tracksResponse: TracksBinnedDataResponse,
    trackNames: string[],
): BeadData[] {
    return sampleData.map((sample, sampleIndex) => {
        // Use the sample index directly to map to track data
        // since samples should be ordered by genomic position
        const binIndex = sampleIndex;

        // Extract track values for this sample/bin (sanitize NaN for Three.js)
        const trackValues = trackNames.map((trackName) => {
            const trackData = tracksResponse.tracks[trackName];
            if (trackData && trackData.data && binIndex < trackData.data.length) {
                const v = trackData.data[binIndex];
                return Number.isFinite(v) ? v : 0;
            }
            return 0;
        });

        const safeX = Number.isFinite(sample.x) ? sample.x : 0;
        const safeY = Number.isFinite(sample.y) ? sample.y : 0;
        const safeZ = Number.isFinite(sample.z) ? sample.z : 0;

        return {
            position: [safeX, safeY, safeZ],
            trackValues,
            sampleData: { ...sample, x: safeX, y: safeY, z: safeZ },
        };
    });
}

/** The four buffers that make up one pipeline. Each owns GPU memory and must be disposed. */
type PipelineGeometries = {
    triangleFill: THREE.BufferGeometry;
    beadHighlight: THREE.BufferGeometry;
    baselineSkeleton: THREE.BufferGeometry;
    radarPolygon: THREE.BufferGeometry;
};

/**
 * Builds the pipeline geometry. Pure and deliberately outside the component: it samples a
 * Catmull-Rom curve per track across every bead and computes vertex normals over the result, so
 * it must run only when its inputs change - not on every render.
 */
function buildPipelineGeometries(
    beads: BeadData[],
    activeTrackIndices: number[],
    trackNames?: string[],
    trackColorOverride?: string,
): PipelineGeometries | null {
    const numTracks = activeTrackIndices.length;
    const beadRadius = 0.8;
    const maxRadarRadius = 20;
    const scale = 1;

    // No enabled tracks still yields the skeleton tube; the ribbon and radar geometries are just empty.
    if (beads.length < 2) return null;

    const hasValidPositions = beads.every(
        (b) =>
            Number.isFinite(b.position[0]) &&
            Number.isFinite(b.position[1]) &&
            Number.isFinite(b.position[2])
    );
    if (!hasValidPositions) return null;

    // Calculate both baseline and actual radar vertices for each bead
    const beadBaselineVertices = beads.map((bead, beadIndex) => {
        const position = [
            bead.position[0] * scale,
            bead.position[1] * scale,
            bead.position[2] * scale,
        ];

        // Calculate local coordinate system for this bead
        let tangent = new THREE.Vector3(0, 0, 1); // default direction

        // Calculate tangent direction from neighboring beads
        if (beadIndex > 0 && beadIndex < beads.length - 1) {
            const prevPos = [
                beads[beadIndex - 1].position[0] * scale,
                beads[beadIndex - 1].position[1] * scale,
                beads[beadIndex - 1].position[2] * scale,
            ];
            const nextPos = [
                beads[beadIndex + 1].position[0] * scale,
                beads[beadIndex + 1].position[1] * scale,
                beads[beadIndex + 1].position[2] * scale,
            ];

            tangent = new THREE.Vector3(
                nextPos[0] - prevPos[0],
                nextPos[1] - prevPos[1],
                nextPos[2] - prevPos[2]
            );
            if (tangent.lengthSq() > 1e-10) tangent.normalize();
        } else if (beadIndex === 0 && beads.length > 1) {
            const nextPos = [
                beads[1].position[0] * scale,
                beads[1].position[1] * scale,
                beads[1].position[2] * scale,
            ];

            tangent = new THREE.Vector3(
                nextPos[0] - position[0],
                nextPos[1] - position[1],
                nextPos[2] - position[2]
            );
            if (tangent.lengthSq() > 1e-10) tangent.normalize();
        } else if (beadIndex === beads.length - 1 && beads.length > 1) {
            const prevPos = [
                beads[beadIndex - 1].position[0] * scale,
                beads[beadIndex - 1].position[1] * scale,
                beads[beadIndex - 1].position[2] * scale,
            ];

            tangent = new THREE.Vector3(
                position[0] - prevPos[0],
                position[1] - prevPos[1],
                position[2] - prevPos[2]
            );
            if (tangent.lengthSq() > 1e-10) tangent.normalize();
        }

        // Use a global reference direction to ensure consistency
        const globalUp = new THREE.Vector3(0, 0, 1);
        let right = new THREE.Vector3();
        let up = new THREE.Vector3();

        right.crossVectors(tangent, globalUp);

        if (right.lengthSq() < 1e-6) {
            const altUp = new THREE.Vector3(1, 0, 0);
            right.crossVectors(tangent, altUp);
        }
        if (right.lengthSq() > 1e-10) right.normalize();
        up.crossVectors(right, tangent);
        if (up.lengthSq() > 1e-10) up.normalize();

        // Calculate baseline vertices (tangent to sphere - baseline radar plot)
        const baselineVertices: THREE.Vector3[] = [];
        // Calculate actual signal vertices  
        const actualVertices: THREE.Vector3[] = [];

        const baselineRadius = beadRadius * 1.05; // Baseline radius (tangent to sphere)

        for (let i = 0; i < numTracks; i++) {
            const angle = (i / numTracks) * Math.PI * 2;
            // Use the actual track index to get the correct track value
            const trackIdx = activeTrackIndices[i];
            const rawVal = bead.trackValues?.[trackIdx];
            const trackValue = Number.isFinite(rawVal) ? rawVal : 0;

            // Baseline vertex (white skeleton)
            const baselineX = Math.cos(angle) * baselineRadius;
            const baselineY = Math.sin(angle) * baselineRadius;
            const baselineWorldPos = new THREE.Vector3(
                position[0] + right.x * baselineX + up.x * baselineY,
                position[1] + right.y * baselineX + up.y * baselineY,
                position[2] + right.z * baselineX + up.z * baselineY
            );
            baselineVertices.push(baselineWorldPos);

            // Actual signal vertex
            const actualRadius = baselineRadius + trackValue * maxRadarRadius;
            const actualX = Math.cos(angle) * actualRadius;
            const actualY = Math.sin(angle) * actualRadius;
            const actualWorldPos = new THREE.Vector3(
                position[0] + right.x * actualX + up.x * actualY,
                position[1] + right.y * actualX + up.y * actualY,
                position[2] + right.z * actualX + up.z * actualY
            );
            actualVertices.push(actualWorldPos);
        }

        return { baseline: baselineVertices, actual: actualVertices };
    });

    // Create white baseline skeleton connections between beads using tube geometry
    // Collect all bead center positions to create a smooth curve
    const beadCenterPoints = beads.map(bead => new THREE.Vector3(
        bead.position[0] * scale,
        bead.position[1] * scale,
        bead.position[2] * scale
    ));

    // Create a smooth curve through all bead centers
    const connectionCurve = new THREE.CatmullRomCurve3(beadCenterPoints, false, 'catmullrom', 0.3);

    // Create tube geometry for the connection line
    const tubeRadius = 0.5; // Adjust this value to make the line thicker or thinner
    const tubularSegments = beads.length * 20; // More segments for smoother curves
    const radialSegments = 8; // Circular cross-section
    const baselineSkeletonGeometry = new THREE.TubeGeometry(
        connectionCurve,
        tubularSegments,
        tubeRadius,
        radialSegments,
        false
    );

    // Create radar polygon outlines for each bead (white baseline)
    const radarPolygonGeometry = new THREE.BufferGeometry();
    const radarPolygonVertices: number[] = [];
    const radarPolygonColors: number[] = [];

    // Ribbon fill + per-bead darker highlight, both built from a single global Catmull-Rom
    // curve per track so there are no gaps between beads.
    const triangleFillGeometry    = new THREE.BufferGeometry();
    const beadHighlightGeometry   = new THREE.BufferGeometry();
    const triangleVertices:  number[] = [];
    const triangleColors:    number[] = [];
    const triangleIndices:   number[] = [];
    const highlightVertices: number[] = [];
    const highlightColors:   number[] = [];
    const highlightIndices:  number[] = [];
    let   triIdx  = 0;
    let   hiIdx   = 0;

    // subdivisionsPerSegment must be even so that the bead index lands exactly on a sample.
    const subdivisionsPerSegment = 8;
    // One quad on each side of the bead (bead sits exactly on the boundary between them).
    const highlightHalfWidth = 1;

    for (let trackIdx = 0; trackIdx < numTracks; trackIdx++) {
        const allBaselinePoints = beads.map((_, i) => beadBaselineVertices[i].baseline[trackIdx]);
        const allActualPoints   = beads.map((_, i) => beadBaselineVertices[i].actual[trackIdx]);

        // One continuous curve through every bead – no per-segment slicing needed.
        const baselineCurve = new THREE.CatmullRomCurve3(allBaselinePoints, false, 'catmullrom', 0.3);
        const actualCurve   = new THREE.CatmullRomCurve3(allActualPoints,   false, 'catmullrom', 0.3);

        const totalSamples   = (beads.length - 1) * subdivisionsPerSegment + 1;
        const baselinePoints = baselineCurve.getPoints(totalSamples - 1);
        const actualPoints   = actualCurve.getPoints(totalSamples - 1);

        const originalTrackIdx = activeTrackIndices[trackIdx];
        const trackName  = trackNames?.[originalTrackIdx];
        const trackColor = new THREE.Color(
            trackColorOverride ?? getTrackColor(trackName, originalTrackIdx),
        );
        const hsl = { h: 0, s: 0, l: 0 };
        trackColor.getHSL(hsl);
        const darkColor = new THREE.Color().setHSL(hsl.h, hsl.s, hsl.l * 1.5);

        // --- Full ribbon (normal track color) ---
        for (let i = 0; i < baselinePoints.length - 1; i++) {
            const bl1 = baselinePoints[i],  bl2 = baselinePoints[i + 1];
            const ac1 = actualPoints[i],    ac2 = actualPoints[i + 1];
            triangleVertices.push(bl1.x, bl1.y, bl1.z, bl2.x, bl2.y, bl2.z,
                                  ac1.x, ac1.y, ac1.z, ac2.x, ac2.y, ac2.z);
            for (let j = 0; j < 4; j++) triangleColors.push(trackColor.r, trackColor.g, trackColor.b);
            triangleIndices.push(triIdx, triIdx + 1, triIdx + 2,
                                 triIdx + 1, triIdx + 3, triIdx + 2);
            triIdx += 4;
        }

        // --- Darker highlight patch on the same ribbon surface at each bead ---
        // Bead beadIdx sits at sample index (beadIdx * subdivisionsPerSegment) in the array.
        for (let beadIdx = 0; beadIdx < beads.length; beadIdx++) {
            const center = beadIdx * subdivisionsPerSegment;
            // lo…hi gives exactly highlightHalfWidth quads on each side of the bead boundary:
            //   quads [center-1, center] and [center, center+1]
            const lo = Math.max(0, center - highlightHalfWidth);
            const hi = Math.min(baselinePoints.length - 2, center + highlightHalfWidth - 1);

            for (let i = lo; i <= hi; i++) {
                const bl1 = baselinePoints[i],  bl2 = baselinePoints[i + 1];
                const ac1 = actualPoints[i],    ac2 = actualPoints[i + 1];
                highlightVertices.push(bl1.x, bl1.y, bl1.z, bl2.x, bl2.y, bl2.z,
                                       ac1.x, ac1.y, ac1.z, ac2.x, ac2.y, ac2.z);
                for (let j = 0; j < 4; j++) highlightColors.push(darkColor.r, darkColor.g, darkColor.b);
                highlightIndices.push(hiIdx, hiIdx + 1, hiIdx + 2,
                                      hiIdx + 1, hiIdx + 3, hiIdx + 2);
                hiIdx += 4;
            }
        }
    }

    // Build radar polygon outlines for each bead (white baseline)
    for (let beadIdx = 0; beadIdx < beads.length; beadIdx++) {
        const beadBaseline = beadBaselineVertices[beadIdx].baseline;
        for (let trackIdx = 0; trackIdx < numTracks; trackIdx++) {
            const nextTrackIdx = (trackIdx + 1) % numTracks;
            const cv = beadBaseline[trackIdx];
            const nv = beadBaseline[nextTrackIdx];
            radarPolygonVertices.push(cv.x, cv.y, cv.z, nv.x, nv.y, nv.z);
            const w = new THREE.Color("#ffffff");
            radarPolygonColors.push(w.r, w.g, w.b, w.r, w.g, w.b);
        }
    }

    // Set geometry attributes
    radarPolygonGeometry.setAttribute('position', new THREE.Float32BufferAttribute(radarPolygonVertices, 3));
    radarPolygonGeometry.setAttribute('color',    new THREE.Float32BufferAttribute(radarPolygonColors,   3));

    triangleFillGeometry.setAttribute('position', new THREE.Float32BufferAttribute(triangleVertices, 3));
    triangleFillGeometry.setAttribute('color',    new THREE.Float32BufferAttribute(triangleColors,   3));
    triangleFillGeometry.setIndex(triangleIndices);
    triangleFillGeometry.computeVertexNormals();

    beadHighlightGeometry.setAttribute('position', new THREE.Float32BufferAttribute(highlightVertices, 3));
    beadHighlightGeometry.setAttribute('color',    new THREE.Float32BufferAttribute(highlightColors,   3));
    beadHighlightGeometry.setIndex(highlightIndices);
    beadHighlightGeometry.computeVertexNormals();

    return {
        triangleFill: triangleFillGeometry,
        beadHighlight: beadHighlightGeometry,
        baselineSkeleton: baselineSkeletonGeometry,
        radarPolygon: radarPolygonGeometry,
    };
}

// Component to create connected pipeline from all beads
function ChromosomePipeline({ beads, enabledTrackIndices, trackNames, opacity = 1, trackColorOverride }: { beads: BeadData[]; enabledTrackIndices?: number[]; trackNames?: string[]; opacity?: number; trackColorOverride?: string }) {
    const totalTracks = beads[0]?.trackValues.length || 5;
    // Use all tracks if enabledTrackIndices is not provided
    const activeTrackIndices = useMemo(
        () => enabledTrackIndices ?? Array.from({ length: totalTracks }, (_, i) => i),
        [enabledTrackIndices, totalTracks]
    );

    const geometries = useMemo(
        () => buildPipelineGeometries(beads, activeTrackIndices, trackNames, trackColorOverride),
        [beads, activeTrackIndices, trackNames, trackColorOverride]
    );

    // Each geometry holds a GPU buffer, so the superseded set has to be released explicitly -
    // otherwise every rebuild leaks one pipeline's worth of vertex data.
    useEffect(() => () => {
        if (!geometries) return;
        geometries.triangleFill.dispose();
        geometries.beadHighlight.dispose();
        geometries.baselineSkeleton.dispose();
        geometries.radarPolygon.dispose();
    }, [geometries]);

    if (!geometries) return null;

    return (
        <group>
            {/* Full ribbon – normal track color */}
            <mesh geometry={geometries.triangleFill}>
                <meshBasicMaterial vertexColors transparent opacity={0.8 * opacity} side={THREE.DoubleSide} />
            </mesh>

            {/* Per-bead highlight – same ribbon surface, darker color */}
            <mesh geometry={geometries.beadHighlight}>
                <meshBasicMaterial vertexColors transparent={opacity < 1} opacity={opacity} side={THREE.DoubleSide} depthWrite={false} />
            </mesh>

            {/* Baseline skeleton connections - white tube between beads */}
            <mesh geometry={geometries.baselineSkeleton}>
                <meshStandardMaterial
                    color="#ffffff"
                    transparent
                    opacity={0.9 * opacity}
                    metalness={0.3}
                    roughness={0.4}
                />
            </mesh>

            {/* Radar plot polygon outlines - white polygons at each bead */}
            <lineSegments geometry={geometries.radarPolygon}>
                <lineBasicMaterial vertexColors linewidth={3} transparent opacity={0.9 * opacity} />
            </lineSegments>
        </group>
    );
}

// Component for Start Marker (Cone shape)
function StartMarker({ position, beadData, onClick, onHover, beadIndex, nextPosition, scaleInBox = 1, disablePointerEvents = false }: {
    position: [number, number, number];
    beadData: BeadData;
    onClick: (bead: BeadData, beadIndex: number) => void;
    onHover: (beadIndex: number | null) => void;
    beadIndex: number;
    nextPosition?: [number, number, number];
    scaleInBox?: number;
    disablePointerEvents?: boolean;
}) {
    const markerSize = 25; // Larger cone marker for start/end beads
    const markerHeight = markerSize * 1.2;
    const markerColor = "#999"; // Both start/end markers are black
    // apex = Y:0, base = Y:-markerHeight in rotation-group local space
    // label sits beyond the base along the cone axis
    const labelY = -(markerHeight + markerSize * 0.6);

    // Calculate rotation to point cone tip towards the next bead
    const rotation = useMemo(() => {
        if (!nextPosition) {
            return new THREE.Euler(Math.PI / 2, 0, 0); // Default upward
        }

        // Direction from current position to next position
        const direction = new THREE.Vector3(
            nextPosition[0] - position[0],
            nextPosition[1] - position[1],
            nextPosition[2] - position[2]
        ).normalize();

        // Cone default direction is +Y (0, 1, 0)
        const defaultDir = new THREE.Vector3(0, 1, 0);

        // Calculate quaternion to rotate from default to target direction
        const quaternion = new THREE.Quaternion();
        quaternion.setFromUnitVectors(defaultDir, direction);

        // Convert to Euler angles
        const euler = new THREE.Euler();
        euler.setFromQuaternion(quaternion);

        return euler;
    }, [position, nextPosition]);

    return (
        <group position={position} scale={[scaleInBox, scaleInBox, scaleInBox]}>
            <group rotation={rotation}>
                <Html
                    position={[0, labelY, 0]}
                    center
                    sprite
                    zIndexRange={[220, 120]}
                    style={{ pointerEvents: "none" }}
                >
                    <div style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        background: "rgba(0, 0, 0, 0.55)",
                        color: "#ffffff",
                        border: "1px solid rgba(255, 255, 255, 0.2)",
                        borderRadius: "6px",
                        padding: "2px 6px 1px 7px",
                        fontSize: "12px",
                        fontWeight: 600,
                        lineHeight: 1,
                        letterSpacing: "0.3px",
                        textIndent: "0.3px",
                        textTransform: "uppercase",
                        whiteSpace: "nowrap",
                    }}>
                        s
                    </div>
                </Html>
                <mesh
                    position={[0, -markerHeight / 2, 0]}
                    raycast={disablePointerEvents ? SKIP_RAYCAST : MESH_RAYCAST}
                    onClick={(e) => {
                        e.stopPropagation();
                        onClick(beadData, beadIndex);
                    }}
                    onPointerOver={() => { if (!disablePointerEvents) onHover(beadIndex); }}
                    onPointerOut={() => { if (!disablePointerEvents) onHover(null); }}
                >
                    <coneGeometry args={[markerSize * 0.5, markerHeight, 6]} />
                    <meshStandardMaterial
                        color={markerColor}
                        transparent={false}
                        opacity={1}
                        metalness={0.4}
                        roughness={0.2}
                        emissive={markerColor}
                        emissiveIntensity={0.3}
                    />
                </mesh>
            </group>
        </group>
    );
}

// Component for End Marker (Cone shape, apex pointing toward previous bead)
function EndMarker({ position, beadData, onClick, onHover, beadIndex, prevPosition, scaleInBox = 1, disablePointerEvents = false }: {
    position: [number, number, number];
    beadData: BeadData;
    onClick: (bead: BeadData, beadIndex: number) => void;
    onHover: (beadIndex: number | null) => void;
    beadIndex: number;
    prevPosition?: [number, number, number];
    scaleInBox?: number;
    disablePointerEvents?: boolean;
}) {
    const markerSize = 25; // Larger cone marker for start/end beads
    const markerHeight = markerSize * 1.2;
    const markerColor = "#999"; // Both start/end markers are black
    // apex = Y:0, base = Y:-markerHeight in rotation-group local space
    // label sits beyond the base along the cone axis
    const labelY = -(markerHeight + markerSize * 0.6);

    // Calculate rotation to point cone apex toward the previous bead
    const rotation = useMemo(() => {
        if (!prevPosition) {
            return new THREE.Euler(-Math.PI / 2, 0, 0); // Default downward
        }

        // Direction from current position to previous position (apex points back)
        const direction = new THREE.Vector3(
            prevPosition[0] - position[0],
            prevPosition[1] - position[1],
            prevPosition[2] - position[2]
        ).normalize();

        // Cone default apex direction is +Y (0, 1, 0)
        const defaultDir = new THREE.Vector3(0, 1, 0);

        // Calculate quaternion to rotate from default to target direction
        const quaternion = new THREE.Quaternion();
        quaternion.setFromUnitVectors(defaultDir, direction);

        const euler = new THREE.Euler();
        euler.setFromQuaternion(quaternion);

        return euler;
    }, [position, prevPosition]);

    return (
        <group position={position} scale={[scaleInBox, scaleInBox, scaleInBox]}>
            <group rotation={rotation}>
                <Html
                    position={[0, labelY, 0]}
                    center
                    sprite
                    zIndexRange={[220, 120]}
                    style={{ pointerEvents: "none" }}
                >
                    <div style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        background: "rgba(0, 0, 0, 0.55)",
                        color: "#ffffff",
                        border: "1px solid rgba(255, 255, 255, 0.2)",
                        borderRadius: "6px",
                        padding: "2px 5px 1px 7px",
                        fontSize: "12px",
                        fontWeight: 600,
                        lineHeight: 1,
                        letterSpacing: "0.3px",
                        textIndent: "0.3px",
                        textTransform: "uppercase",
                        whiteSpace: "nowrap",
                    }}>
                        e
                    </div>
                </Html>
                <mesh
                    position={[0, -markerHeight / 2, 0]}
                    raycast={disablePointerEvents ? SKIP_RAYCAST : MESH_RAYCAST}
                    onClick={(e) => {
                        e.stopPropagation();
                        onClick(beadData, beadIndex);
                    }}
                    onPointerOver={() => { if (!disablePointerEvents) onHover(beadIndex); }}
                    onPointerOut={() => { if (!disablePointerEvents) onHover(null); }}
                >
                    <coneGeometry args={[markerSize * 0.5, markerHeight, 6]} />
                    <meshStandardMaterial
                        color={markerColor}
                        transparent={false}
                        opacity={1}
                        metalness={0.4}
                        roughness={0.2}
                        emissive={markerColor}
                        emissiveIntensity={0.3}
                    />
                </mesh>
            </group>
        </group>
    );
}

/** One bead's contribution to an instanced group. */
type BeadInstance = { beadIndex: number; radius: number; color: string };

/**
 * Draws a whole group of beads in one call.
 *
 * Each bead used to be its own <mesh> with its own geometry and material, so a few hundred beads
 * meant that many draw calls per canvas - and, because r3f raycasts every object that carries an
 * event handler, that many intersection tests on every pointer event. Here the geometry is a unit
 * sphere, the radius rides in the instance matrix and the colour in instanceColor.
 *
 * The old per-bead material varied emissiveIntensity but never set emissive, which leaves the
 * emissive term black - it had no visible effect, so it is not reproduced.
 */
function BeadInstancedGroup({
    instances,
    beads,
    onBeadClick,
    onBeadHover,
    disablePointerEvents,
}: {
    instances: BeadInstance[];
    beads: BeadData[];
    onBeadClick: (bead: BeadData, beadIndex: number) => void;
    onBeadHover: (beadIndex: number | null) => void;
    disablePointerEvents: boolean;
}) {
    const meshRef = useRef<THREE.InstancedMesh>(null);

    useLayoutEffect(() => {
        const mesh = meshRef.current;
        if (!mesh) return;
        const transform = new THREE.Object3D();
        const color = new THREE.Color();
        instances.forEach((instance, i) => {
            const position = beads[instance.beadIndex].position;
            transform.position.set(position[0], position[1], position[2]);
            transform.scale.setScalar(instance.radius);
            transform.updateMatrix();
            mesh.setMatrixAt(i, transform.matrix);
            mesh.setColorAt(i, color.set(instance.color));
        });
        mesh.instanceMatrix.needsUpdate = true;
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
        // Frustum culling and the raycaster's early-out both read this
        mesh.computeBoundingSphere();
    }, [instances, beads]);

    if (instances.length === 0) return null;

    return (
        <instancedMesh
            ref={meshRef}
            // r3f compares args element by element, so this only reconstructs on a count change
            args={[undefined, undefined, instances.length]}
            raycast={disablePointerEvents ? SKIP_RAYCAST : INSTANCED_MESH_RAYCAST}
            onClick={(e) => {
                if (e.instanceId == null) return;
                e.stopPropagation();
                const beadIndex = instances[e.instanceId].beadIndex;
                onBeadClick(beads[beadIndex], beadIndex);
            }}
            onPointerOver={(e) => {
                if (disablePointerEvents || e.instanceId == null) return;
                onBeadHover(instances[e.instanceId].beadIndex);
            }}
            onPointerOut={() => { if (!disablePointerEvents) onBeadHover(null); }}
        >
            <sphereGeometry args={[1, 16, 16]} />
            <meshStandardMaterial
                opacity={BEAD_OPAQUE_OPACITY}
                metalness={0.3}
                roughness={0.1}
            />
        </instancedMesh>
    );
}

/** Parallel white stripes wrapped around an enhancer bead; the count is the bead's k value. */
function BeadStripes({ position, beadRadius, kValue }: {
    position: [number, number, number];
    beadRadius: number;
    kValue: number;
}) {
    const totalStripes = Math.min(kValue, 5); // Use k value directly to determine stripe count

    // Calculate symmetric positions around center (y=0)
    const yPositions: number[] = [];
    const maxRange = 1.8;

    if (totalStripes % 2 === 1) {
        // Odd number: include center stripe at y=0
        const halfStripes = Math.floor(totalStripes / 2);
        const spacing = maxRange / totalStripes;
        for (let i = -halfStripes; i <= halfStripes; i++) {
            yPositions.push(i * spacing);
        }
    } else {
        // Even number: symmetric around center, no center stripe
        const halfStripes = totalStripes / 2;
        const spacing = maxRange / (totalStripes + 1);
        for (let i = 1; i <= halfStripes; i++) {
            yPositions.push(-i * spacing);
            yPositions.push(i * spacing);
        }
        yPositions.sort((a, b) => a - b);
    }

    return (
        <group position={position}>
            {yPositions.map((yOffset, idx) => {
                const stripeY = yOffset * beadRadius;
                const stripeHeight = beadRadius * 0.15; // tape width
                const thetaStart = Math.acos((stripeY + stripeHeight / 2) / beadRadius);
                const thetaLength = Math.acos((stripeY - stripeHeight / 2) / beadRadius) - thetaStart;

                return (
                    <mesh key={`stripe-${idx}`} raycast={SKIP_RAYCAST}>
                        <sphereGeometry
                            args={[
                                beadRadius * 1.001,
                                64,
                                32,
                                0,
                                Math.PI * 2,
                                thetaStart,
                                thetaLength
                            ]}
                        />
                        <meshStandardMaterial
                            color="#FFFFFF"
                            emissive="#FFFFFF"
                            emissiveIntensity={0.5}
                            metalness={0.0}
                            roughness={0.7}
                            transparent
                            opacity={0.9}
                            side={THREE.DoubleSide}
                        />
                    </mesh>
                );
            })}
        </group>
    );
}

/** Confirmation bubble anchored to the bead the user just clicked. */
function AddEnhancerPopup({ position, beadRadius, onConfirm, onCancel }: {
    position: [number, number, number];
    beadRadius: number;
    onConfirm: () => void;
    onCancel: () => void;
}) {
    return (
        <group position={position}>
            <Html
                position={[beadRadius + 5, beadRadius + 5, 0]}
                style={{
                    transform: 'translate3d(0, 0, 0)',
                    pointerEvents: 'auto',
                }}
                center={false}
                zIndexRange={[100, 0]}
            >
                <div
                    style={{
                        background: 'rgba(30, 41, 59, 0.98)',
                        border: '2px solid rgba(100, 116, 139, 0.6)',
                        borderRadius: '12px',
                        padding: '10px 12px',
                        minWidth: '150px',
                        boxShadow: '0 8px 24px rgba(0, 0, 0, 0.5)',
                        color: '#fff',
                        fontSize: '14px',
                        whiteSpace: 'nowrap',
                    }}
                    onPointerDown={(e) => e.stopPropagation()}
                    onPointerUp={(e) => e.stopPropagation()}
                    onClick={(e) => e.stopPropagation()}
                >
                    <div style={{ marginBottom: '14px', fontWeight: 600, fontSize: '15px' }}>
                        Add to Enhancer Bins?
                    </div>
                    <div style={{ display: 'flex', gap: '12px', justifyContent: 'space-between' }}>
                        <button
                            onClick={(e) => {
                                e.stopPropagation();
                                onCancel();
                            }}
                            style={{
                                padding: '2px 10px',
                                border: '1px solid rgba(100, 116, 139, 0.6)',
                                borderRadius: '6px',
                                background: 'rgba(55, 65, 81, 0.9)',
                                color: 'rgba(255, 255, 255, 0.85)',
                                cursor: 'pointer',
                                fontSize: '14px',
                                fontWeight: 500,
                            }}
                        >
                            Cancel
                        </button>
                        <button
                            onClick={(e) => {
                                e.stopPropagation();
                                onConfirm();
                            }}
                            style={{
                                padding: '8px 18px',
                                border: '1px solid #D8A865',
                                borderRadius: '6px',
                                background: 'rgba(216, 168, 101, 0.9)',
                                color: '#fff',
                                cursor: 'pointer',
                                fontSize: '14px',
                                fontWeight: 600,
                            }}
                        >
                            Confirm
                        </button>
                    </div>
                </div>
            </Html>
        </group>
    );
}

// 3D translucent membrane wrapping beads within a TAD range (convex hull + padding)
function TADMembrane({ beads, tadRange, scale = 1 }: {
    beads: BeadData[];
    tadRange: { start: number; end: number };
    scale?: number;
}) {
    const geometry = useMemo(() => {
        const positions: THREE.Vector3[] = [];
        for (let i = tadRange.start; i < tadRange.end; i++) {
            if (i >= 0 && i < beads.length) {
                const bead = beads[i];
                positions.push(new THREE.Vector3(
                    bead.position[0] * scale,
                    bead.position[1] * scale,
                    bead.position[2] * scale,
                ));
            }
        }

        if (positions.length < 4) return null;

        const centroid = new THREE.Vector3();
        positions.forEach(p => centroid.add(p));
        centroid.divideScalar(positions.length);

        const padding = 8;
        const expandedPoints = positions.map(p => {
            const dir = new THREE.Vector3().subVectors(p, centroid);
            const len = dir.length();
            if (len < 1e-6) return p.clone().add(new THREE.Vector3(padding, 0, 0));
            return p.clone().add(dir.normalize().multiplyScalar(padding));
        });

        try {
            return new ConvexGeometry(expandedPoints);
        } catch {
            return null;
        }
    }, [beads, tadRange, scale]);

    if (!geometry) return null;

    return (
        <mesh geometry={geometry}>
            <meshPhysicalMaterial
                color="#999999"
                transparent
                opacity={0.18}
                side={THREE.DoubleSide}
                metalness={0.05}
                roughness={0.4}
                depthWrite={false}
                emissive="#999999"
                emissiveIntensity={0.15}
            />
        </mesh>
    );
}

// Component to render all beads with analysis results
function BeadsDisplay({
    beads,
    selectedBeadIndex,
    onBeadClick,
    onBeadHover,
    hoveredBeadIndex,
    genePositions,
    enhancerBeadIndices,
    chromHMMBeadIndices,
    beadEnrichmentData,
    pendingEnhancerBeadIndex,
    onAddEnhancerConfirm,
    onAddEnhancerCancel,
    disableBeadPointerEvents = false,
}: {
    beads: BeadData[];
    selectedBeadIndex: number | null;
    onBeadClick: (bead: BeadData, beadIndex: number) => void;
    onBeadHover?: (beadIndex: number | null) => void;
    hoveredBeadIndex?: number | null;
    genePositions: number[];
    enhancerBeadIndices: number[];
    chromHMMBeadIndices: number[];
    beadEnrichmentData: { [key: number]: number };
    pendingEnhancerBeadIndex: number | null;
    onAddEnhancerConfirm: () => void;
    onAddEnhancerCancel: () => void;
    disableBeadPointerEvents?: boolean;
}) {
    const lastIndex = beads.length - 1;
    const handleBeadHover = onBeadHover ?? NOOP;

    // Membership is tested once per bead, so as arrays these lookups were O(beads x highlights)
    const geneIndexSet = useMemo(() => new Set(genePositions), [genePositions]);
    const enhancerIndexSet = useMemo(() => new Set(enhancerBeadIndices), [enhancerBeadIndices]);
    const chromHMMIndexSet = useMemo(() => new Set(chromHMMBeadIndices), [chromHMMBeadIndices]);

    // First and last bead are drawn as cones, everything between them is instanced.
    const { beadInstances, radiiByBeadIndex } = useMemo(() => {
        const instances: BeadInstance[] = [];
        const radii = new Map<number, number>();

        for (let index = 1; index < lastIndex; index++) {
            const isSelected = selectedBeadIndex === index;
            const isGeneHighlighted = geneIndexSet.has(index);
            const isEnhancerHighlighted = enhancerIndexSet.has(index);
            const isChromHMMHighlighted = chromHMMIndexSet.has(index);
            const isHovered = hoveredBeadIndex === index;

            const radius =
                isEnhancerHighlighted ||
                isHovered ||
                isSelected ||
                isGeneHighlighted ||
                isChromHMMHighlighted
                    ? BEAD_ENLARGED_RADIUS
                    : BEAD_BASE_RADIUS;

            let color = BEAD_COLOR_DEFAULT;
            if (isSelected) {
                color = BEAD_COLOR_HIGHLIGHT;
            } else if (isGeneHighlighted) {
                color = BEAD_COLOR_GENE;
            } else if (isHovered) {
                color = BEAD_COLOR_HIGHLIGHT;
            } else if (isEnhancerHighlighted) {
                color = BEAD_COLOR_HIGHLIGHT;
            } else if (isChromHMMHighlighted) {
                color = BEAD_COLOR_CHROMHMM;
            }

            radii.set(index, radius);
            instances.push({ beadIndex: index, radius, color });
        }

        return { beadInstances: instances, radiiByBeadIndex: radii };
    }, [
        lastIndex,
        selectedBeadIndex,
        hoveredBeadIndex,
        geneIndexSet,
        enhancerIndexSet,
        chromHMMIndexSet,
    ]);

    // Stripes stay individual meshes - only enhancer beads carrying a k value get them
    const stripedBeads = useMemo(() => {
        const striped: Array<{ beadIndex: number; radius: number; kValue: number }> = [];
        for (let index = 1; index < lastIndex; index++) {
            if (!enhancerIndexSet.has(index)) continue;
            const kValue = beadEnrichmentData[index];
            if (!kValue || kValue <= 0) continue;
            striped.push({ beadIndex: index, radius: radiiByBeadIndex.get(index) ?? BEAD_BASE_RADIUS, kValue });
        }
        return striped;
    }, [lastIndex, enhancerIndexSet, beadEnrichmentData, radiiByBeadIndex]);

    const popupBeadIndex =
        pendingEnhancerBeadIndex != null && pendingEnhancerBeadIndex > 0 && pendingEnhancerBeadIndex < lastIndex
            ? pendingEnhancerBeadIndex
            : null;

    return (
        <group>
            {beads.length > 0 && (
                <StartMarker
                    position={beads[0].position}
                    beadData={beads[0]}
                    onClick={onBeadClick}
                    onHover={handleBeadHover}
                    beadIndex={0}
                    nextPosition={beads[1]?.position}
                    disablePointerEvents={disableBeadPointerEvents}
                />
            )}

            {lastIndex > 0 && (
                <EndMarker
                    position={beads[lastIndex].position}
                    beadData={beads[lastIndex]}
                    onClick={onBeadClick}
                    onHover={handleBeadHover}
                    beadIndex={lastIndex}
                    prevPosition={beads[lastIndex - 1]?.position}
                    disablePointerEvents={disableBeadPointerEvents}
                />
            )}

            <BeadInstancedGroup
                instances={beadInstances}
                beads={beads}
                onBeadClick={onBeadClick}
                onBeadHover={handleBeadHover}
                disablePointerEvents={disableBeadPointerEvents}
            />

            {/* Enhancer Stripes - display parallel horizontal stripes ONLY on selected enhancer beads */}
            {stripedBeads.map(({ beadIndex, radius, kValue }) => (
                <BeadStripes
                    key={`stripes-${beadIndex}`}
                    position={beads[beadIndex].position}
                    beadRadius={radius}
                    kValue={kValue}
                />
            ))}

            {/* Add to Enhancer Popup */}
            {popupBeadIndex != null && (
                <AddEnhancerPopup
                    position={beads[popupBeadIndex].position}
                    beadRadius={radiiByBeadIndex.get(popupBeadIndex) ?? BEAD_BASE_RADIUS}
                    onConfirm={onAddEnhancerConfirm}
                    onCancel={onAddEnhancerCancel}
                />
            )}
        </group>
    );
}

// Invisible component: calls onFirstPaint once after first frame with content (used to hide loading overlay only after 3D has painted)
function FirstFrameNotifier({ onFirstPaint, hasContent }: { onFirstPaint: () => void; hasContent: boolean }) {
    const fired = useRef(false);
    useFrame(() => {
        if (hasContent && !fired.current) {
            fired.current = true;
            onFirstPaint();
        }
    });
    return null;
}

// Fades the <canvas> itself, not its wrapper: the wrapper carries the scene's background colour, so
// only the structure appears to fade in and no page background shows through.
function fadeInCanvas(canvas: HTMLCanvasElement, animate: boolean) {
    canvas.style.transition = "none";
    canvas.style.opacity = animate ? "0" : "1";
    if (!animate) return;
    // Two frames: the first paints at opacity 0, so the change below actually transitions.
    requestAnimationFrame(() => requestAnimationFrame(() => {
        canvas.style.transition = `opacity ${APPEAR_DURATION_MS}ms ease-out`;
        canvas.style.opacity = "1";
    }));
}

// OrbitControls that open on the structure's best view (see computeBestView), framing every bead,
// and rotate around the structure's centre. The view is fitted once per structure and again when
// empty space in this canvas is double-clicked; anything else (tracks, colours, overlays) leaves
// the camera alone.
function CenteredOrbitControls({
    beads,
    onOrbitingChange,
}: {
    beads: BeadData[];
    onOrbitingChange?: (active: boolean) => void;
}) {
    const orbitingChangeRef = useRef(onOrbitingChange);
    orbitingChangeRef.current = onOrbitingChange;

    const invalidate = useThree((state) => state.invalidate);
    const camera = useThree((state) => state.camera);
    const size = useThree((state) => state.size);
    const gl = useThree((state) => state.gl);
    const scene = useThree((state) => state.scene);
    const controlsRef = useRef<OrbitControlsImpl | null>(null);

    // beads is rebuilt whenever tracks load or toggle, with the same coordinates. Keying the fit on
    // the coordinates instead keeps a track change from yanking the camera back.
    const geometryKey = useMemo(() => {
        let h = 0;
        beads.forEach((b, i) => {
            h += (i + 1) * (b.position[0] + 3 * b.position[1] + 7 * b.position[2]);
        });
        return `${beads.length}:${h}`;
    }, [beads]);
    const fittedKeyRef = useRef<string | null>(null);
    const resetRequestedRef = useRef(false);
    const events = useThree((state) => state.events);

    // OrbitControls reports "start" on pointer down, before anyone knows whether this is a click or
    // a drag. Switching bead picking off right there swallowed plain clicks: picking came back only
    // after the click event had already been raycast. So only real pointer travel counts as orbiting,
    // and the click ending a drag is stopped here, ahead of r3f's own (bubble-phase) listener - r3f's
    // e.delta only compares press and release points, so a drag that returns home would still pick.
    useEffect(() => {
        const el = (events.connected as HTMLElement | undefined) ?? gl.domElement;
        let down: { x: number; y: number } | null = null;
        let dragging = false;
        let eatClick = false;
        const onDown = (e: PointerEvent) => {
            down = { x: e.clientX, y: e.clientY };
            dragging = false;
            eatClick = false;
        };
        const onMove = (e: PointerEvent) => {
            if (!down || dragging) return;
            if (Math.hypot(e.clientX - down.x, e.clientY - down.y) > DRAG_THRESHOLD_PX) {
                dragging = true;
                orbitingChangeRef.current?.(true);
            }
        };
        const onUp = () => {
            if (dragging) orbitingChangeRef.current?.(false);
            eatClick = dragging;
            down = null;
            dragging = false;
        };
        const onClickCapture = (e: MouseEvent) => {
            if (eatClick) e.stopImmediatePropagation();
            eatClick = false;
        };
        el.addEventListener("click", onClickCapture, true);
        el.addEventListener("pointerdown", onDown);
        el.addEventListener("pointermove", onMove);
        el.addEventListener("pointerup", onUp);
        el.addEventListener("pointercancel", onUp);
        return () => {
            if (dragging) orbitingChangeRef.current?.(false);
            el.removeEventListener("pointerdown", onDown);
            el.removeEventListener("pointermove", onMove);
            el.removeEventListener("pointerup", onUp);
            el.removeEventListener("pointercancel", onUp);
            el.removeEventListener("click", onClickCapture, true);
        };
    }, [events, gl]);

    // Listening on this canvas's own element keeps every canvas's reset independent. Only a miss
    // counts: double-clicking a bead, ribbon or ring must not throw the view away.
    useEffect(() => {
        const el = gl.domElement;
        const raycaster = new THREE.Raycaster();
        const pointer = new THREE.Vector2();
        const onDoubleClick = (e: MouseEvent) => {
            const rect = el.getBoundingClientRect();
            pointer.set(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
            raycaster.setFromCamera(pointer, camera);
            const hit = raycaster.intersectObjects(scene.children, true).some(({ object }) => {
                for (let o: THREE.Object3D | null = object; o; o = o.parent) if (!o.visible) return false;
                return true;
            });
            if (!hit) {
                resetRequestedRef.current = true;
                invalidate();
            }
        };
        el.addEventListener("dblclick", onDoubleClick);
        return () => el.removeEventListener("dblclick", onDoubleClick);
    }, [gl, scene, camera, invalidate]);

    useEffect(() => {
        invalidate();
    }, [geometryKey, invalidate]);

    const flightRef = useRef<CameraFlight | null>(null);

    // Fitted inside the frame loop rather than in an effect: an effect can run after the frame that
    // first shows the new beads, and that frame is the one FirstFrameNotifier lifts the loading
    // overlay on - so the structure flashed at the old camera before jumping to the best view.
    // Here the camera is placed before that very frame renders.
    useFrame(() => {
        const controls = controlsRef.current;
        if (!controls || !(camera instanceof THREE.PerspectiveCamera)) return;

        const isNewStructure = fittedKeyRef.current !== geometryKey;
        if ((isNewStructure || resetRequestedRef.current) && beads.length > 0 && size.width > 0 && size.height > 0) {
            const view = computeBestView(beads.map((b) => b.position as Vec3), {
                fovDeg: camera.fov,
                aspect: size.width / size.height,
                margin: BEST_VIEW_MARGIN,
            });
            if (view) {
                fittedKeyRef.current = geometryKey;
                resetRequestedRef.current = false;

                const toTarget = new THREE.Vector3(...view.target);
                const toOffset = new THREE.Vector3(...view.position).sub(toTarget);
                const toUp = new THREE.Vector3(...view.up);
                const animate = !prefersReducedMotion();

                if (isNewStructure) {
                    // Start the entrance pose right away so no frame shows the old camera.
                    camera.up.copy(toUp);
                    controls.target.copy(toTarget);
                    camera.position.copy(toTarget).addScaledVector(toOffset, animate ? APPEAR_DOLLY_FACTOR : 1);
                    controls.update();
                    fadeInCanvas(gl.domElement, animate);
                }

                const fromOffset = camera.position.clone().sub(controls.target);
                const fromDir = fromOffset.clone().normalize();
                const toDir = toOffset.clone().normalize();
                flightRef.current = animate
                    ? {
                        start: performance.now(),
                        duration: isNewStructure ? APPEAR_DURATION_MS : RESET_DURATION_MS,
                        fromTarget: controls.target.clone(),
                        toTarget,
                        fromDir,
                        rotation: new THREE.Quaternion().setFromUnitVectors(fromDir, toDir),
                        fromDistance: fromOffset.length(),
                        toDistance: toOffset.length(),
                        fromUp: camera.up.clone(),
                        toUp,
                    }
                    : null;
                if (!animate) {
                    camera.up.copy(toUp);
                    controls.target.copy(toTarget);
                    camera.position.copy(toTarget).add(toOffset);
                    controls.update();
                }
            }
        }

        const flight = flightRef.current;
        if (!flight) return;
        const t = Math.min(1, (performance.now() - flight.start) / flight.duration);
        const k = easeOutCubic(t);
        const dir = flight.fromDir.clone().applyQuaternion(new THREE.Quaternion().slerp(flight.rotation, k));
        const up = flight.fromUp.clone().lerp(flight.toUp, k);
        camera.up.copy(up.lengthSq() > 1e-6 ? up.normalize() : flight.toUp);
        controls.target.lerpVectors(flight.fromTarget, flight.toTarget, k);
        camera.position.copy(controls.target).addScaledVector(dir, THREE.MathUtils.lerp(flight.fromDistance, flight.toDistance, k));
        controls.update();
        if (t >= 1) flightRef.current = null;
        invalidate();
    });

    const gestureActiveRef = useRef(false);
    const lastCameraRef = useRef<{ position: THREE.Vector3; quaternion: THREE.Quaternion; zoom: number } | null>(null);
    const restFramesRef = useRef(0);

    // Frame pacing under frameloop="demand".
    //
    // drei only asks for a frame from OrbitControls' "change" event, and update() goes quiet the
    // moment damping settles within its epsilon - so relying on that alone drops frames whenever
    // one lands in a gap between input events. Wall-clock grace windows paper over it but cannot
    // tell "still moving" from "already stopped", which is worst exactly where the motion is
    // slowest: the tail of a spin.
    //
    // Instead: paint continuously for the whole gesture, and afterwards for as long as the camera
    // is actually still moving, plus a couple of frames so the resting pose is painted. Zoom needs
    // the second half on its own, because three fires start and end synchronously around its wheel
    // handler and the damped zoom happens entirely after that.
    useFrame(() => {
        const last = lastCameraRef.current;
        const moved =
            last === null ||
            last.position.distanceToSquared(camera.position) > CAMERA_REST_EPS ||
            8 * (1 - Math.abs(last.quaternion.dot(camera.quaternion))) > CAMERA_REST_EPS ||
            last.zoom !== camera.zoom;

        if (last === null) {
            lastCameraRef.current = {
                position: camera.position.clone(),
                quaternion: camera.quaternion.clone(),
                zoom: camera.zoom,
            };
        } else {
            last.position.copy(camera.position);
            last.quaternion.copy(camera.quaternion);
            last.zoom = camera.zoom;
        }

        if (gestureActiveRef.current || moved) {
            restFramesRef.current = CAMERA_REST_FRAMES;
            invalidate();
        } else if (restFramesRef.current > 0) {
            restFramesRef.current -= 1;
            invalidate();
        }
    });

    return (
        <OrbitControls
            ref={controlsRef}
            enableZoom={true}
            enablePan={true}
            enableRotate={true}
            onStart={() => {
                flightRef.current = null; // the user takes over mid-flight
                gestureActiveRef.current = true;
                invalidate(); // bootstrap the loop; the useFrame above keeps it going
            }}
            onEnd={() => {
                gestureActiveRef.current = false;
            }}
        />
    );
}

// Main 3D scene component
function ChromosomeScene({
    beads,
    selectedBeadIndex,
    onBeadClick,
    onBeadHover,
    hoveredBeadIndex,
    genePositions,
    enhancerBeadIndices,
    chromHMMBeadIndices,
    showCombinationRings,
    beadEnrichmentData,
    enhancerGroups: _enhancerGroups,
    significantCombinations,
    hoveredRing,
    setHoveredRing,
    selectedCombinationKeys,
    enabledTrackIndices,
    pipelineBeads: pipelineBeadsProp,
    pipelineEnabledTrackIndices: pipelineEnabledTrackIndicesProp,
    pipelineTrackColorOverride,
    trackNames,
    pipelineOpacity,
    pendingEnhancerBeadIndex,
    onAddEnhancerConfirm,
    onAddEnhancerCancel,
    tssPosition,
    highlightedTADRange,
    onFirstPaint,
}: {
    beads: BeadData[];
    selectedBeadIndex: number | null;
    onBeadClick: (bead: BeadData, beadIndex: number) => void;
    onBeadHover?: (beadIndex: number | null) => void;
    hoveredBeadIndex?: number | null;
    genePositions: number[];
    enhancerBeadIndices: number[];
    chromHMMBeadIndices: number[];
    // "Show Results" hides only the combination rings; k stripes and enhancer beads stay
    showCombinationRings: boolean;
    beadEnrichmentData: { [key: number]: number };
    enhancerGroups: Array<{ beadIndices: number[] }>;
    significantCombinations: SignificantCombination[];
    hoveredRing: { type: string, index: number } | null;
    setHoveredRing: (ring: { type: string, index: number } | null) => void;
    selectedCombinationKeys: string[];
    enabledTrackIndices: number[];
    pipelineBeads?: BeadData[] | null;
    pipelineEnabledTrackIndices?: number[];
    pipelineTrackColorOverride?: string;
    trackNames?: string[];
    pipelineOpacity: number;
    pendingEnhancerBeadIndex: number | null;
    onAddEnhancerConfirm: () => void;
    onAddEnhancerCancel: () => void;
    tssPosition: number | null;
    highlightedTADRange?: { start: number; end: number } | null;
    onFirstPaint?: () => void;
}) {
    const [orbitInteracting, setOrbitInteracting] = useState(false);
    const hoverClearRef = useRef({ onBeadHover, setHoveredRing });
    hoverClearRef.current = { onBeadHover, setHoveredRing };

    const handleOrbitingChange = useCallback((active: boolean) => {
        setOrbitInteracting(active);
        if (active) {
            const h = hoverClearRef.current;
            h.onBeadHover?.(null);
            h.setHoveredRing(null);
        }
    }, []);

    // Ring tubes are high-segment-count geometry and carry the same GPU buffers as the pipeline.
    // Built inline in the JSX they were re-allocated, re-uploaded and leaked on every render -
    // including the renders that hovering a ring or starting an orbit trigger.
    const combinationRings = useMemo(() => {
        const rings: Array<{ originalIdx: number; geometry: THREE.TubeGeometry }> = [];
        if (!showCombinationRings) return rings;

        significantCombinations.forEach((combination, originalIdx) => {
            // Filter by selected combination keys
            if (!selectedCombinationKeys.includes(`combo-${originalIdx}`)) return;

            const beadIds = combination.bead_ids;

            // Need at least 2 beads to form a ring
            if (!beadIds || beadIds.length < 2) return;

            // Get 3D coordinates for all beads in this combination
            const points = beadIds.map(beadIdx => {
                if (beadIdx >= beads.length) return null;
                const bead = beads[beadIdx];
                if (!bead) return null;
                return new THREE.Vector3(bead.position[0], bead.position[1], bead.position[2]);
            }).filter(p => p !== null) as THREE.Vector3[];

            if (points.length < 2) return;

            // For 2 points, create an elliptical loop
            let curvePoints = points;
            if (points.length === 2) {
                const p1 = points[0];
                const p2 = points[1];
                const mid = new THREE.Vector3().addVectors(p1, p2).multiplyScalar(0.5);
                const dir = new THREE.Vector3().subVectors(p2, p1);
                if (dir.lengthSq() < 1e-10) return;
                dir.normalize();
                const perp = new THREE.Vector3(-dir.y, dir.x, dir.z);
                if (perp.lengthSq() > 1e-10) perp.normalize().multiplyScalar(8);
                const offset1 = mid.clone().add(perp);
                const offset2 = mid.clone().sub(perp);
                curvePoints = [p1, offset1, p2, offset2];
            }

            const curve = new THREE.CatmullRomCurve3(curvePoints, true, 'catmullrom', 0.2);
            rings.push({
                originalIdx,
                geometry: new THREE.TubeGeometry(curve, curvePoints.length * 64, 1, 16, true),
            });
        });

        return rings;
    }, [showCombinationRings, significantCombinations, selectedCombinationKeys, beads]);

    useEffect(() => () => {
        combinationRings.forEach((ring) => ring.geometry.dispose());
    }, [combinationRings]);

    return (
        <>
        <group>
            {onFirstPaint != null && (
                <FirstFrameNotifier onFirstPaint={onFirstPaint} hasContent={(beads?.length ?? 0) > 0} />
            )}
            {/* Individual bead spheres */}
            <BeadsDisplay
                beads={beads}
                selectedBeadIndex={selectedBeadIndex}
                onBeadClick={onBeadClick}
                onBeadHover={onBeadHover}
                hoveredBeadIndex={hoveredBeadIndex}
                genePositions={genePositions}
                enhancerBeadIndices={enhancerBeadIndices}
                chromHMMBeadIndices={chromHMMBeadIndices}
                beadEnrichmentData={beadEnrichmentData}
                pendingEnhancerBeadIndex={pendingEnhancerBeadIndex}
                onAddEnhancerConfirm={onAddEnhancerConfirm}
                onAddEnhancerCancel={onAddEnhancerCancel}
                disableBeadPointerEvents={orbitInteracting}
            />

            {/* TAD membrane wrapping highlighted beads */}
            {highlightedTADRange && (
                <TADMembrane beads={beads} tadRange={highlightedTADRange} />
            )}

            {/* Connected pipeline with track surfaces (use formula score beads when must/not have tracks) */}
            <ChromosomePipeline
                beads={pipelineBeadsProp ?? beads}
                enabledTrackIndices={pipelineEnabledTrackIndicesProp ?? enabledTrackIndices}
                trackNames={trackNames}
                trackColorOverride={pipelineTrackColorOverride}
                opacity={pipelineOpacity}
            />

            {/* Rings for significant combinations from API (filtered by selected combinations) */}
            {combinationRings
                .map(({ originalIdx, geometry: tubeGeometry }) => {
                    // Use different colors for different combinations
                    // Use originalIdx to ensure consistent color assignment
                    const colors = ['#FF6B9D', '#00FF88', '#FFD700', '#00BFFF', '#FF4500', '#9370DB'];
                    const color = colors[originalIdx % colors.length];

                    // Determine opacity based on hover state
                    const isHovered = hoveredRing?.type === 'combination' && hoveredRing?.index === originalIdx;
                    const opacity = hoveredRing && !isHovered ? 0.2 : 0.9;
                    const emissiveIntensity = isHovered ? 1.2 : 0.8;

                    return (
                        <group key={`significant-combination-ring-${originalIdx}`}>
                            <mesh
                                geometry={tubeGeometry}
                                raycast={orbitInteracting ? SKIP_RAYCAST : MESH_RAYCAST}
                                onPointerOver={() => { if (!orbitInteracting) setHoveredRing({ type: 'combination', index: originalIdx }); }}
                                onPointerOut={() => { if (!orbitInteracting) setHoveredRing(null); }}
                            >
                                <meshStandardMaterial
                                    color={color}
                                    emissive={color}
                                    emissiveIntensity={emissiveIntensity}
                                    metalness={0.3}
                                    roughness={0.4}
                                    transparent
                                    opacity={opacity}
                                />
                            </mesh>
                        </group>
                    );
                })}

            {/* Enhanced lighting for brighter beads */}
            <ambientLight intensity={1} />
            <directionalLight position={[10, 10, 5]} intensity={1.5} />
            <directionalLight position={[-10, -10, 5]} intensity={1.2} />
            <pointLight position={[10, -10, 10]} intensity={0.8} />
            <pointLight position={[-10, 10, 10]} intensity={0.8} />
            <pointLight position={[0, 0, 15]} intensity={1.0} />
        </group>
        <CenteredOrbitControls beads={beads} onOrbitingChange={handleOrbitingChange} />
        </>
    );
}

// TAD detection from distance matrix (insulation score, local maxima = boundaries)
const detectTADs = (distMatrix: number[][], windowSize = 5): Array<{ start: number; end: number }> => {
    const numBeads = distMatrix.length;
    const insulation_scores: number[] = [];

    for (let i = 0; i < numBeads; i++) {
        if (i < windowSize || i > numBeads - windowSize) {
            insulation_scores.push(NaN);
            continue;
        }
        let sum = 0;
        let count = 0;
        for (let row = i - windowSize; row < i; row++) {
            for (let col = i; col < i + windowSize; col++) {
                sum += distMatrix[row][col];
                count++;
            }
        }
        insulation_scores.push(sum / count);
    }

    const boundaries = [0];
    for (let i = 1; i < insulation_scores.length - 1; i++) {
        if (!isNaN(insulation_scores[i])) {
            if (insulation_scores[i] > insulation_scores[i - 1] &&
                insulation_scores[i] > insulation_scores[i + 1]) {
                boundaries.push(i);
            }
        }
    }
    boundaries.push(numBeads);

    const tadIntervals: Array<{ start: number; end: number }> = [];
    for (let i = 0; i < boundaries.length - 1; i++) {
        const start = boundaries[i];
        const end = boundaries[i + 1];
        if (end - start > 2) {
            tadIntervals.push({ start, end });
        }
    }
    return tadIntervals;
};

// Unified single-hue color scale: dark teal -> bright white-blue (high contrast)
function heatmapColorScale(t: number): string {
    const s = Math.min(1, Math.max(0, t));
    const r = Math.round(6 + (224 - 6) * s);
    const g = Math.round(78 + (242 - 78) * s);
    const b = Math.round(101 + (255 - 101) * s);
    return `rgb(${r},${g},${b})`;
}

// Component for Bead Distance Heatmap (bottom-right of 3D views)
function BeadDistanceHeatmap({
    beads,
    size = BEAD_DISTANCE_HEATMAP_SIZE_PX,
    insetRight,
    hoveredBeadIndex,
    viewKey,
    highlightedTAD,
    onTADClick,
    hicData = null,
    startValue = 0,
    endValue = 0,
    binSize = 5000,
    visible = true,
}: {
    beads: BeadData[];
    size?: number;
    insetRight?: number;
    hoveredBeadIndex?: number | null;
    viewKey?: string;
    highlightedTAD?: { start: number; end: number } | null;
    onTADClick?: (viewKey: string, tad: { start: number; end: number } | null) => void;
    hicData?: Array<{ ibp: number; jbp: number; fq: number; fdr: number; rawc: number }> | null;
    startValue?: number;
    endValue?: number;
    binSize?: number;
    visible?: boolean;
}) {
    const canvasRef = useRef<HTMLCanvasElement>(null);

    // Map (bead_i, bead_j) -> {fq, fdr, rawc} from Hi-C data (like hicHeatmap)
    const hicMap = useMemo(() => {
        if (!hicData || hicData.length === 0 || binSize <= 0) return new Map<string, { fq: number; fdr: number; rawc: number }>();
        const maxBin = endValue > startValue ? Math.floor((endValue - startValue) / binSize) : 0;
        const map = new Map<string, { fq: number; fdr: number; rawc: number }>();
        for (const d of hicData) {
            const bi = Math.floor((d.ibp - startValue) / binSize);
            const bj = Math.floor((d.jbp - startValue) / binSize);
            if (bi >= 0 && bj >= 0 && bi < maxBin && bj < maxBin) {
                const key1 = `${bi},${bj}`;
                const key2 = `${bj},${bi}`;
                const val = { fq: d.fq, fdr: d.fdr, rawc: d.rawc };
                map.set(key1, val);
                map.set(key2, val);
            }
        }
        return map;
    }, [hicData, startValue, endValue, binSize]);

    const { matrix, minVal, maxVal } = useMemo(() => {
        if (!beads || beads.length < 2) return { matrix: [] as number[][], minVal: 0, maxVal: 1 };

        const n = beads.length;
        const mat: number[][] = Array.from({ length: n }, () => Array(n).fill(0));

        let minD = Infinity;
        let maxD = -Infinity;

        for (let i = 0; i < n; i++) {
            for (let j = i; j < n; j++) {
                if (i === j) {
                    mat[i][j] = 0;
                    continue;
                }
                const [xi, yi, zi] = beads[i].position;
                const [xj, yj, zj] = beads[j].position;
                const d = Math.sqrt((xi - xj) ** 2 + (yi - yj) ** 2 + (zi - zj) ** 2);
                mat[i][j] = mat[j][i] = d;
                if (d > 0) {
                    minD = Math.min(minD, d);
                    maxD = Math.max(maxD, d);
                }
            }
        }

        return {
            matrix: mat,
            minVal: minD === Infinity ? 0 : minD,
            maxVal: maxD === -Infinity ? 1 : maxD,
        };
    }, [beads]);

    const tadIntervals = useMemo(() => {
        if (!matrix || matrix.length < 10) return [];
        return detectTADs(matrix, 5);
    }, [matrix]);

    // The matrix underneath is one fillRect per cell - n^2 of them, plus a colour string each.
    // It used to be repainted by the same effect that draws the crosshair, so every bead the
    // cursor crossed in the 3D view cost a full repaint, synchronously inside the pointer event.
    // Painting it once into an offscreen canvas keeps hover on the cheap overlay path.
    const baseLayer = useMemo(() => {
        const n = matrix.length;
        if (n === 0 || size <= 0) return null;

        const offscreen = document.createElement("canvas");
        offscreen.width = size;
        offscreen.height = size;
        const ctx = offscreen.getContext("2d");
        if (!ctx) return null;

        const cellW = size / n;
        const cellH = size / n;
        const colorMax = maxVal * 0.25;
        const range = colorMax - minVal || 1;

        const hasHic = hicMap.size > 0;

        for (let i = 0; i < n; i++) {
            for (let j = 0; j < n; j++) {
                let fillColor: string;
                if (i > j) {
                    // Below diagonal (on screen: top-left): distance matrix
                    const t = range > 0 ? Math.min(1, Math.max(0, (matrix[i][j] - minVal) / range)) : 0;
                    fillColor = heatmapColorScale(t); // small distance = dark, large = bright
                } else {
                    // Above diagonal + diagonal (on screen: bottom-right, i<=j): Hi-C data when available
                    if (hasHic) {
                        const key = `${i},${j}`;
                        const hic = hicMap.get(key);
                        if (hic) {
                            const t = Math.min(1, hic.fq / 0.3);
                            fillColor = heatmapColorScale(t); // small contact = dark, large = bright
                        } else {
                            const t = range > 0 ? Math.min(1, Math.max(0, (matrix[i][j] - minVal) / range)) : 0;
                            fillColor = heatmapColorScale(t); // small distance = dark, large = bright
                        }
                    } else {
                        const t = range > 0 ? Math.min(1, Math.max(0, (matrix[i][j] - minVal) / range)) : 0;
                        fillColor = heatmapColorScale(t); // small distance = dark, large = bright
                    }
                }
                ctx.fillStyle = fillColor;
                // Flip y so diagonal runs from bottom-left to top-right
                ctx.fillRect(j * cellW, (n - 1 - i) * cellH, cellW + 0.5, cellH + 0.5);
            }
        }

        return offscreen;
    }, [matrix, minVal, maxVal, size, hicMap]);

    // Overlay pass: blit the cached matrix, then the TAD boxes and the hover crosshair.
    useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas || !baseLayer) return;

        const ctx = canvas.getContext("2d");
        if (!ctx) return;

        const n = matrix.length;
        const cellW = size / n;
        const cellH = size / n;

        ctx.clearRect(0, 0, size, size);
        ctx.drawImage(baseLayer, 0, 0);

        // Draw TAD boundaries only in upper triangle (i<j); in canvas y-flipped, that's top-left
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(size, 0);
        ctx.lineTo(0, size);
        ctx.closePath();
        ctx.clip();
        for (const { start, end } of tadIntervals) {
            const isHighlighted = highlightedTAD && highlightedTAD.start === start && highlightedTAD.end === end;
            ctx.lineWidth = isHighlighted ? 3 : 1;
            ctx.strokeStyle = isHighlighted ? "#333333" : "#ffffff";
            ctx.setLineDash([]);
            const x = start * cellW;
            const y = (n - end) * cellH;
            const w = (end - start) * cellW;
            const h = (end - start) * cellH;
            ctx.strokeRect(x, y, w, h);
        }
        ctx.restore();

        // Draw crosshair when bead is hovered
        if (hoveredBeadIndex != null && hoveredBeadIndex >= 0 && hoveredBeadIndex < n) {
            ctx.strokeStyle = "#000000";
            ctx.lineWidth = 3;
            ctx.setLineDash([2, 2]);
            const cx = (hoveredBeadIndex + 0.5) * cellW;
            const cy = (n - 1 - hoveredBeadIndex + 0.5) * cellH;
            ctx.beginPath();
            ctx.moveTo(cx, 0);
            ctx.lineTo(cx, size);
            ctx.moveTo(0, cy);
            ctx.lineTo(size, cy);
            ctx.stroke();
            ctx.setLineDash([]);
        }

    }, [baseLayer, matrix, size, hoveredBeadIndex, tadIntervals, highlightedTAD, viewKey]);

    const handleCanvasClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
        if (!viewKey || !onTADClick) return;
        const rect = canvasRef.current?.getBoundingClientRect();
        if (!rect) return;
        const px = e.clientX - rect.left;
        const py = e.clientY - rect.top;
        const n = matrix.length;
        const cellW = size / n;
        const cellH = size / n;
        for (const { start, end } of tadIntervals) {
            const x = start * cellW;
            const y = (n - end) * cellH;
            const w = (end - start) * cellW;
            const h = (end - start) * cellH;
            if (px >= x && px <= x + w && py >= y && py <= y + h) {
                if (highlightedTAD && highlightedTAD.start === start && highlightedTAD.end === end) {
                    onTADClick(viewKey, null);
                } else {
                    onTADClick(viewKey, { start, end });
                }
                return;
            }
        }
    };

    if (!beads || beads.length < 2) return null;

    return (
        <div
            className={visible ? "overlay-toggle" : "overlay-toggle overlay-toggle--hidden"}
            style={{
                transformOrigin: "bottom right",
                position: "absolute",
                bottom: "10px",
                right: insetRight !== undefined ? `${insetRight}px` : "10px",
                background: "rgba(30, 41, 59, 0.95)",
                border: "1px solid rgba(100, 116, 139, 0.5)",
                borderRadius: "6px",
                padding: "6px",
                zIndex: 900,
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                gap: "4px",
            }}
        >
            <canvas
                ref={canvasRef}
                width={size}
                height={size}
                style={{ display: "block", borderRadius: "4px", cursor: viewKey && onTADClick ? "pointer" : undefined }}
                onClick={handleCanvasClick}
            />
        </div>
    );
}

// Main component
// Component for 2D Radar Plot
function RadarPlot2D({ beadData, trackNames, enabledTrackIndices }: { beadData: BeadData; trackNames: string[]; enabledTrackIndices?: number[] }) {
    const size = 230;
    const centerX = size / 2;
    const centerY = size / 2;
    const radius = 69;

    // Use all tracks if enabledTrackIndices is not provided
    const activeIndices = enabledTrackIndices ?? Array.from({ length: trackNames.length }, (_, i) => i);
    const numTracks = activeIndices.length;

    if (numTracks === 0) {
        return (
            <div style={{ marginTop: "15px", color: "rgba(255,255,255,0.5)", fontSize: "12px", textAlign: "center" }}>
                No tracks enabled
            </div>
        );
    }

    // Calculate polygon points from origin to actual signal values
    const actualPoints = [];

    for (let i = 0; i < numTracks; i++) {
        const angle = (i / numTracks) * 2 * Math.PI - Math.PI / 2; // Start from top

        // Get the original track index
        const originalIdx = activeIndices[i];
        // Actual signal point from center (origin)
        const trackValue = beadData.trackValues[originalIdx] || 0;
        const actualRadius = trackValue * radius; // Direct scaling from origin
        const actualX = centerX + Math.cos(angle) * actualRadius;
        const actualY = centerY + Math.sin(angle) * actualRadius;
        actualPoints.push(`${actualX},${actualY}`);
    }

    return (
        <>
            <svg width={size} height={size} style={{ background: "rgba(30, 41, 59, 0.6)", borderRadius: "4px" }}>
                {/* Grid circles */}
                <circle cx={centerX} cy={centerY} r={radius * 0.3} fill="none" stroke="#666" strokeWidth="0.5" />
                <circle cx={centerX} cy={centerY} r={radius * 0.6} fill="none" stroke="#666" strokeWidth="0.5" />
                <circle cx={centerX} cy={centerY} r={radius} fill="none" stroke="#666" strokeWidth="0.5" />

                {/* Axis lines */}
                {Array.from({ length: numTracks }, (_, i) => {
                    const angle = (i / numTracks) * 2 * Math.PI - Math.PI / 2;
                    const x2 = centerX + Math.cos(angle) * radius;
                    const y2 = centerY + Math.sin(angle) * radius;
                    return (
                        <line
                            key={i}
                            x1={centerX}
                            y1={centerY}
                            x2={x2}
                            y2={y2}
                            stroke="#666"
                            strokeWidth="0.5"
                        />
                    );
                })}

                {/* Signal polygon from origin with gradient fill - for single track, draw line only */}
                {numTracks === 1 ? (
                    <line
                        x1={centerX}
                        y1={centerY}
                        x2={parseFloat(actualPoints[0].split(',')[0])}
                        y2={parseFloat(actualPoints[0].split(',')[1])}
                        stroke="#64a6ff"
                        strokeWidth="3"
                    />
                ) : (
                    <polygon
                        points={actualPoints.join(' ')}
                        fill="rgba(100, 150, 255, 0.3)"
                        stroke="#64a6ff"
                        strokeWidth="1.5"
                    />
                )}

                {/* Track labels - use original indices for colors */}
                {activeIndices.map((originalIdx, i) => {
                    const angle = (i / numTracks) * 2 * Math.PI - Math.PI / 2;
                    const labelRadius = radius + 12;
                    const x = centerX + Math.cos(angle) * labelRadius;
                    const y = centerY + Math.sin(angle) * labelRadius;
                    return (
                        <text
                            key={originalIdx}
                            x={x}
                            y={y}
                            fill={getTrackColor(trackNames[originalIdx], originalIdx)}
                            fontSize="8"
                            textAnchor="middle"
                            dominantBaseline="central"
                        >
                            {trackNames[originalIdx]}
                        </text>
                    );
                })}
            </svg>
        </>
    );
}

export interface ViewerPanelProps {
    sessionId?: string;
    resolution?: number;
    cellLine: string;
    chrId: string;
    startValue: number;
    endValue: number;
    sampleId: number;
    trackNames: string[];
    normalize: boolean;
    viewKey?: string;
    showCloseButton?: boolean;
    onClose?: () => void;
    gammaValue?: number;
    onGammaChange?: (value: number) => void;
    /** Header toggles: the info/legend card and the distance heatmaps (this panel and its comparison drawer). */
    showInfoPanel?: boolean;
    showHeatmap?: boolean;
}

function ChromosomeViewerPanel({
    sessionId,
    resolution,
    cellLine,
    chrId,
    startValue,
    endValue,
    sampleId,
    trackNames = ["DNase", "H3K4me1", "H3K4me3", "H3K27ac", "H3K27me3", "RNASeq"],
    normalize = true,
    viewKey: panelViewKey = "main",
    showCloseButton = false,
    onClose,
    gammaValue: externalGammaValue,
    onGammaChange: externalOnGammaChange,
    showInfoPanel = true,
    showHeatmap = true,
}: ViewerPanelProps) {
    const [searchParams, setSearchParams] = useSearchParams();
    const effectiveResolution = resolution ?? 5000;
    const { isLoading: globalLoading, updateProgress, finishLoading } = useLoading();
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [selectedBeadIndex, setSelectedBeadIndex] = useState<number | null>(null);
    const [genes, setGenes] = useState<Gene[]>([]);
    const [genesLoading, setGenesLoading] = useState(false);
    const [selectedGene, setSelectedGene] = useState<string | undefined>(undefined);
    const [tssMode, setTssMode] = useState(false);
    // genePositions calculated via useMemo for smooth TSS toggle

    // Enhancer states
    const [enhancerBinsDensity, setEnhancerBinsDensity] = useState<EnhancerBin[]>([]);
    const [selectedEnhancerBins, setSelectedEnhancerBins] = useState<number[]>([]);
    const [enhancerBinsPopoverOpen, setEnhancerBinsPopoverOpen] = useState(false);
    const [enhancerBinsLoading, setEnhancerBinsLoading] = useState(false);
    const [enhancerAnalysisLoading, setEnhancerAnalysisLoading] = useState(false);
    const [enhancerBeadIndices, setEnhancerBeadIndices] = useState<number[]>([]);
    const [showEnhancerAnalysis, setShowEnhancerAnalysis] = useState(false);
    const [analysisData, setAnalysisData] = useState<EnhancerPromoterAnalysisResponse | null>(null);

    // Enhancer-Promoter analysis result rendering states
    const [showAnalysisResult, setShowAnalysisResult] = useState(false);
    const [beadEnrichmentData, setBeadEnrichmentData] = useState<{ [key: number]: number }>({});
    const [isPromoterAnalysisActive, setIsPromoterAnalysisActive] = useState(false);
    const [enhancerGroups, setEnhancerGroups] = useState<Array<{ beadIndices: number[] }>>([]);
    const [significantCombinations, setSignificantCombinations] = useState<SignificantCombination[]>([]);
    // Scoped by viewKey like hoveredBead: without it, hovering a ring in one comparison view
    // dimmed the rings in every other view, since they all read the same value.
    const [hoveredRing, setHoveredRing] = useState<{ viewKey: string; type: string; index: number } | null>(null);

    // Combination filtering states
    const [availableKValues, setAvailableKValues] = useState<number[]>([]);
    const [_selectedKValues, setSelectedKValues] = useState<number[]>([]);
    const [selectedCombinationKeys, setSelectedCombinationKeys] = useState<string[]>([]);
    const [kValuesPopoverOpen, setKValuesPopoverOpen] = useState(false);
    const [combinationStructureData, setCombinationStructureData] = useState<Record<string, CombinationStructureAnalysisResponse | null>>({});
    const [loadingCombinationKey, setLoadingCombinationKey] = useState<string | null>(null);
    const [expandedComboKeys, setExpandedComboKeys] = useState<string[]>([]);
    const [expandedKKeys, setExpandedKKeys] = useState<string[]>([]);
    const [selectedSubtypeKeys, setSelectedSubtypeKeys] = useState<Set<string>>(new Set());

    // Track table states
    const [trackTableModalVisible, setTrackTableModalVisible] = useState(false);
    const [trackDataSource, setTrackDataSource] = useState<any[]>([]);
    const [selectedTrackData, setSelectedTrackData] = useState<any[]>([]);
    const [_trackKey, setTrackKey] = useState<string | null>(null);
    const [_searchText, setSearchText] = useState('');
    const [searchedColumn, setSearchedColumn] = useState('');
    const [tableKey, setTableKey] = useState(0);
    const searchInput = useRef<any>(null);
    const [addedTracks, setAddedTracks] = useState<any[]>([]);
    const [disabledTrackIds, setDisabledTrackIds] = useState<Set<string>>(new Set());
    const [trackIdsInMustBox, setTrackIdsInMustBox] = useState<string[]>([]);
    const [trackIdsInNotBox, setTrackIdsInNotBox] = useState<string[]>([]);
    const [selectedPreset, setSelectedPreset] = useState<string | null>(null);
    const [customFormulas, setCustomFormulas] = useState<FormulaItem[]>([]);
    const [showAddFormulaModal, setShowAddFormulaModal] = useState(false);
    const [addFormulaName, setAddFormulaName] = useState('');
    const [sampleDataState, setSampleDataState] = useState<SampleData[]>([]);
    const [initialTracksDataState, setInitialTracksDataState] = useState<TracksBinnedDataResponse | null>(null);
    const [hicData, setHicData] = useState<Array<{ ibp: number; jbp: number; fq: number; fdr: number; rawc: number }> | null>(null);
    const [tracksRawDataState, setTracksRawDataState] = useState<Record<string, number[]>>({});
    const [encodeTracksDataState, setEncodeTracksDataState] = useState<Record<string, { data: number[] }>>({});
    const [encodeTracksRawDataState, setEncodeTracksRawDataState] = useState<Record<string, number[]>>({});
    const [encodeTracksLoading, setEncodeTracksLoading] = useState<Set<string>>(new Set());

    // ChromHMM states (uploadChromHMMCsv set when loading from session)
    const [uploadChromHMMCsv, setUploadChromHMMCsv] = useState<string | null>(null);
    // Distance matrix (NPZ) - required for Enhancer Bins & Filter Combination in upload mode
    const [uploadDistanceMatrixBlob, setUploadDistanceMatrixBlob] = useState<Blob | null>(null);
    // Regulation distance threshold τ: entered in the upload modal, fixed for example data
    const [regulationThreshold, setRegulationThreshold] = useState<number>(EXAMPLE_REGULATION_THRESHOLD);
    const [chromHMMData, setChromHMMData] = useState<ChromHMMBin[]>([]);
    const [chromHMMStates, setChromHMMStates] = useState<string[]>([]);
    const [selectedChromHMMState, setSelectedChromHMMState] = useState<string | undefined>(undefined);
    const [chromHMMBeadIndices, setChromHMMBeadIndices] = useState<number[]>([]);

    // Add to Enhancer popup states
    const [pendingEnhancerBeadIndex, setPendingEnhancerBeadIndex] = useState<number | null>(null);
    const [customEnhancerBins, setCustomEnhancerBins] = useState<EnhancerBin[]>([]);

    // Sample comparison states
    const [showSampleComparison, setShowSampleComparison] = useState(false);
    const viewerContainerRef = useRef<HTMLDivElement>(null);
    const comparisonDrawerRef = useRef<HTMLDivElement | null>(null);
    // Drawer resize is deliberately state-free: see handleComparisonResizeStart below.
    const comparisonWidthPctRef = useRef(COMPARISON_MIN_WIDTH_PCT);
    const isDraggingComparisonRef = useRef(false);
    const comparisonResizeRafRef = useRef<number | null>(null);
    const bodyStyleBeforeResizeRef = useRef<{ cursor: string; userSelect: string } | null>(null);
    const [selectedSamplesData, setSelectedSamplesData] = useState<{ [key: string]: BeadData[] }>({});
    const [loadingSamples, setLoadingSamples] = useState<Set<string>>(new Set());
    const [rankedSamples, setRankedSamples] = useState<RankedSampleEntry[]>([]);
    const [rankedSamplesLoading, setRankedSamplesLoading] = useState(false);

    // Hovered bead for heatmap crosshair (viewKey: "main" or sample key)
    const [hoveredBead, setHoveredBead] = useState<{ viewKey: string; beadIndex: number } | null>(null);
    // Right control panel: collapsed shows only the sample picker
    const [controlsExpanded, setControlsExpanded] = useState(true);
    // While the panel collapses/expands, sub-pixel row heights overflow it by a pixel or two. With
    // overflow:auto that flashed an 8px scrollbar, and the width it took made every full-width
    // control (and the track tags) jump. Scrolling is switched off for the length of the animation.
    const [controlsAnimating, setControlsAnimating] = useState(false);
    const controlsAnimTimerRef = useRef<number | null>(null);
    const toggleControls = useCallback(() => {
        setControlsAnimating(true);
        setControlsExpanded((v) => !v);
        if (controlsAnimTimerRef.current != null) window.clearTimeout(controlsAnimTimerRef.current);
        // Matches .overlay-collapse's 0.3s transition, with a little slack.
        controlsAnimTimerRef.current = window.setTimeout(() => setControlsAnimating(false), 380);
    }, []);
    useEffect(() => () => {
        if (controlsAnimTimerRef.current != null) window.clearTimeout(controlsAnimTimerRef.current);
    }, []);

    // Highlighted TAD per view (each sample can have its own, independent)
    const [highlightedTADByView, setHighlightedTADByView] = useState<Record<string, { start: number; end: number }>>({});

    // Pipeline opacity state
    const [pipelineOpacity, setPipelineOpacity] = useState<number>(1);

    // Gamma for track display enhancement (original tracks or formula score)
    // When external gamma props are provided (e.g. parent split layout), use them; otherwise use internal state
    const [internalGammaValue, setInternalGammaValue] = useState<number>(5);
    const gammaValue = externalGammaValue !== undefined ? externalGammaValue : internalGammaValue;
    const setGammaValue = externalOnGammaChange ?? setInternalGammaValue;

    // Initialize addedTracks: from session when available, else from trackNames prop
    useEffect(() => {
        const names = (sessionId && initialTracksDataState && Object.keys(initialTracksDataState.tracks).length > 0)
            ? Object.keys(initialTracksDataState.tracks)
            : (trackNames ?? []);
        if (names.length === 0) return;

        const initialTracks = names.map((name, index) => ({
            name: name,
            type: 'initial',
            id: `initial-${index}`,
            Biosample: cellLine,
            Target: name,
            Accession: `initial-${name}`,
            color: getTrackColor(name, index)
        }));

        setAddedTracks(prevTracks => {
            const encodeTracks = prevTracks.filter(t => t.type === 'encode');
            return [...initialTracks, ...encodeTracks];
        });
    }, [sessionId, trackNames, cellLine, initialTracksDataState]);

    // Clean up box assignments when tracks are removed from addedTracks
    useEffect(() => {
        const validIds = new Set(addedTracks.map(t => t.id));
        setTrackIdsInMustBox(prev => prev.filter(id => validIds.has(id)));
        setTrackIdsInNotBox(prev => prev.filter(id => validIds.has(id)));
    }, [addedTracks]);

    const allFormulas: FormulaItem[] = useMemo(() => [
        ...PRESET_FORMULAS.map(p => ({ key: p.key, label: p.label, formula: p.formula, must: [...p.must], not: [...p.not] })),
        ...customFormulas
    ], [customFormulas]);

    // Auto-clear preset when box contents no longer match the selected preset
    useEffect(() => {
        if (!selectedPreset) return;
        const preset = allFormulas.find(p => p.key === selectedPreset);
        if (!preset) return;
        const mustIds = preset.must.map(n => findTrackIdByName(addedTracks, n)).filter(Boolean) as string[];
        const notIds = preset.not.map(n => findTrackIdByName(addedTracks, n)).filter(Boolean) as string[];
        const mustMatch = mustIds.length === trackIdsInMustBox.length && mustIds.every(id => trackIdsInMustBox.includes(id));
        const notMatch = notIds.length === trackIdsInNotBox.length && notIds.every(id => trackIdsInNotBox.includes(id));
        if (!mustMatch || !notMatch) setSelectedPreset(null);
    }, [selectedPreset, trackIdsInMustBox, trackIdsInNotBox, addedTracks, allFormulas]);

    // Reset analysis results when key parameters change
    useEffect(() => {
        setShowAnalysisResult(false);
        setBeadEnrichmentData({});
        setIsPromoterAnalysisActive(false);
        setAnalysisData(null);
        setShowEnhancerAnalysis(false);
        setEnhancerGroups([]);
        setSignificantCombinations([]);
        setHoveredRing(null);
        setHoveredBead(null);
        setHighlightedTADByView({});
        setAvailableKValues([]);
        setExpandedKKeys([]);
        setSelectedKValues([]);
        setCustomEnhancerBins([]);
        setPendingEnhancerBeadIndex(null);
        // Clear encode track data when region changes (will be re-fetched)
        setEncodeTracksDataState({});
        setEncodeTracksRawDataState({});
        setTracksRawDataState({});
        // Also clear sample comparison data
        setSelectedSamplesData({});
        setShowSampleComparison(false);
        setHicData(null);
    }, [cellLine, chrId, startValue, endValue, sampleId]);

    useEffect(() => {
        const loadRankedSamples = async () => {
            try {
                setRankedSamplesLoading(true);
                if (sessionId) {
                    const session = await getUploadSession(sessionId);
                    if (!session) {
                        setRankedSamples([]);
                        return;
                    }
                    if (!session.distanceMatrixBlob) {
                        const sortedIds = [...(session.sampleIds ?? [])].sort((a, b) => a - b);
                        setRankedSamples(sortedIds.map((sid) => ({ sampleId: sid, pearson: null })));
                        return;
                    }
                    updateProgress(80, 'Computing sample ranking...');
                    const ranking = await apiClient.getSampleCorrelationRanking({
                        cell_line: cellLine,
                        chrId,
                        start_value: startValue,
                        end_value: endValue,
                        sample_ids: session.sampleIds,
                        distanceMatrixBlob: session.distanceMatrixBlob,
                    });
                    const parsed = ranking.ranked_samples.map((item) => ({
                        sampleId: item.sample_id,
                        pearson: item.pearson,
                    }));
                    setRankedSamples(parsed);
                    return;
                }

                const rankedFile = EXAMPLE_RANKED_SAMPLE_FILES[cellLine.toLowerCase()];
                if (!rankedFile) {
                    setRankedSamples([]);
                    return;
                }
                const rankedPath = `/Data/Example/${rankedFile}`;
                const response = await fetch(rankedPath);
                if (!response.ok) {
                    throw new Error(`Failed to load ranked samples: ${response.status}`);
                }
                const csvText = await response.text();
                const lines = csvText.trim().split("\n");
                if (lines.length <= 1) {
                    setRankedSamples([]);
                    return;
                }
                const header = lines[0].split(",").map((h) => h.trim().toLowerCase());
                const sampleIdx = header.findIndex((h) => h === "sample_id" || h === "sampleid");
                const pearsonIdx = header.findIndex((h) => h === "pearson");
                if (sampleIdx < 0 || pearsonIdx < 0) {
                    throw new Error("CSV header must include sample_id and pearson");
                }

                const parsed: RankedSampleEntry[] = [];
                for (let i = 1; i < lines.length; i++) {
                    const cols = lines[i].split(",").map((c) => c.trim());
                    if (cols.length <= Math.max(sampleIdx, pearsonIdx)) continue;
                    const sid = parseInt(cols[sampleIdx], 10);
                    const p = parseFloat(cols[pearsonIdx]);
                    if (!Number.isNaN(sid) && Number.isFinite(p)) {
                        parsed.push({ sampleId: sid, pearson: p });
                    }
                }
                setRankedSamples(parsed);
            } catch (err) {
                console.error("Failed to load ranked sample list:", err);
                setRankedSamples([]);
            } finally {
                setRankedSamplesLoading(false);
            }
        };
        loadRankedSamples();
    }, [sessionId, cellLine, chrId, startValue, endValue, updateProgress]);

    // Create stable tracks configuration key to avoid dependency array size changes
    useEffect(() => {
        const fetchData = async () => {
            try {
                setLoading(true);

                let sampleData: SampleData[];
                let tracksData: TracksBinnedDataResponse;
                let rawTracksFromSession: Record<string, number[]> = {};

                if (sessionId) {
                    // Upload mode: load from IndexedDB
                    if (globalLoading) updateProgress(72, 'Loading from upload session...');
                    const session = await getUploadSession(sessionId);
                    if (!session) {
                        throw new Error('Upload session not found. Please upload again.');
                    }
                    // Use session's selectedSampleId when URL sampleId is missing/invalid or not in session
                    const effectiveSampleId = (session.sampleIds?.includes(sampleId)
                        ? sampleId
                        : (session.selectedSampleId ?? session.sampleIds?.[0] ?? sampleId));
                    if (effectiveSampleId !== sampleId && sessionId) {
                        const next = new URLSearchParams(searchParams);
                        next.set('sampleId', String(effectiveSampleId));
                        setSearchParams(next, { replace: true });
                    }
                    const binSize = session.resolution;
                    const positionLines = session.positionCsvText.trim().split('\n');
                    const headers = positionLines[0].toLowerCase().split(',').map((h) => h.trim());
                    const idCol = headers.find((h) => h === 'id' || h === 'pid') || headers[0];
                    const colIdx = (name: string) => headers.indexOf(name);
                    const allSampleData: SampleData[] = [];
                    for (let i = 1; i < positionLines.length; i++) {
                        const values = positionLines[i].split(',').map((v) => v.trim());
                        if (values.length < 9) continue;
                        const x = parseFloat(values[colIdx('x')] ?? values[6]);
                        const y = parseFloat(values[colIdx('y')] ?? values[7]);
                        const z = parseFloat(values[colIdx('z')] ?? values[8]);
                        allSampleData.push({
                            pid: parseInt(values[colIdx(idCol)] || values[0], 10),
                            cell_line: values[colIdx('cell_line')] || values[1],
                            chrId: values[colIdx('chrid')] || values[2],
                            sampleId: parseInt(values[colIdx('sampleid')] || values[3], 10),
                            start_value: parseInt(values[colIdx('start_value')] || values[4], 10),
                            end_value: parseInt(values[colIdx('end_value')] || values[5], 10),
                            x: Number.isFinite(x) ? x : 0,
                            y: Number.isFinite(y) ? y : 0,
                            z: Number.isFinite(z) ? z : 0,
                        });
                    }
                    sampleData = allSampleData
                        .filter((d) => d.sampleId === effectiveSampleId)
                        .sort((a, b) => a.start_value - b.start_value);
                    if (sampleData.length === 0) {
                        throw new Error(`No data found for sampleId: ${effectiveSampleId}`);
                    }
                    tracksData = {
                        cell_line: session.cellLine,
                        chrId: session.chrId,
                        start_value: session.startValue,
                        end_value: session.endValue,
                        bin_size: binSize,
                        normalized: normalize,
                        tracks: {},
                    };
                    for (const t of session.tracks) {
                        tracksData.tracks[t.name] = { data: t.data };
                        rawTracksFromSession[t.name] = t.raw ?? t.data;
                    }
                    setTracksRawDataState(rawTracksFromSession);
                    setUploadChromHMMCsv(session.chromHMMProcessedCsv);
                    setUploadDistanceMatrixBlob(session.distanceMatrixBlob ?? null);
                    setRegulationThreshold(session.regulationThreshold ?? EXAMPLE_REGULATION_THRESHOLD);
                    setHicData(session.hicData ?? null);
                } else {
                    // Example mode: load from static files
                    if (globalLoading) updateProgress(72, 'Processing 3D structure data...');
                    const positionCsvPath = `/Data/Example/${cellLine}_${chrId}_${startValue}_${endValue}_original_position.csv`;
                    const positionResponse = await fetch(positionCsvPath);
                    const positionText = await positionResponse.text();
                    const positionLines = positionText.trim().split('\n');
                    const allSampleData: SampleData[] = [];
                    for (let i = 1; i < positionLines.length; i++) {
                        const values = positionLines[i].split(',');
                        allSampleData.push({
                            pid: parseInt(values[0], 10),
                            cell_line: values[1],
                            chrId: values[2],
                            sampleId: parseInt(values[3], 10),
                            start_value: parseInt(values[4], 10),
                            end_value: parseInt(values[5], 10),
                            x: parseFloat(values[6]) || 0,
                            y: parseFloat(values[7]) || 0,
                            z: parseFloat(values[8]) || 0,
                        });
                    }
                    sampleData = allSampleData
                        .filter((d) => d.sampleId === sampleId)
                        .sort((a, b) => a.start_value - b.start_value);
                    if (sampleData.length === 0) {
                        throw new Error(`No data found for sampleId: ${sampleId}`);
                    }
                    if (globalLoading) updateProgress(78, 'Processing tracks data...');
                    const tracksJsonPath = `/Data/Tracks/${cellLine}_${chrId}_${startValue}_${endValue}_tracks_data.json`;
                    const tracksResponse = await fetch(tracksJsonPath);
                    const tracksJson = await tracksResponse.json();
                    tracksData = {
                        cell_line: cellLine,
                        chrId: chrId,
                        start_value: startValue,
                        end_value: endValue,
                        bin_size: tracksJson.region.bin_size,
                        normalized: normalize,
                        tracks: {},
                    };
                    for (const trackName of trackNames) {
                        if (tracksJson.tracks[trackName]) {
                            const trackData = normalize
                                ? tracksJson.tracks[trackName].normalized
                                : tracksJson.tracks[trackName].raw;
                            tracksData.tracks[trackName] = { data: trackData };
                        }
                    }
                    const rawTracks: Record<string, number[]> = {};
                    for (const trackName of trackNames) {
                        if (tracksJson.tracks[trackName]?.raw) {
                            rawTracks[trackName] = tracksJson.tracks[trackName].raw;
                        }
                    }
                    setTracksRawDataState(rawTracks);
                    setUploadChromHMMCsv(null);
                    setUploadDistanceMatrixBlob(null);
                    setRegulationThreshold(EXAMPLE_REGULATION_THRESHOLD);
                }

                if (globalLoading) {
                    updateProgress(85, 'Building 3D chromosome structure...');
                }

                // Try to load Hi-C data for example mode (skip for upload mode)
                if (!sessionId) {
                  const hicCsvPath = `/Data/Example/${cellLine}_${chrId}_${startValue}_${endValue}_hic.csv`;
                  try {
                    const hicResponse = await fetch(hicCsvPath);
                    if (hicResponse.ok) {
                        const hicText = await hicResponse.text();
                        const hicLines = hicText.trim().split("\n");
                        const parsed: Array<{ ibp: number; jbp: number; fq: number; fdr: number; rawc: number }> = [];
                        for (let i = 1; i < hicLines.length; i++) {
                            const cols = hicLines[i].split(",");
                            if (cols.length >= 7) {
                                parsed.push({
                                    ibp: parseInt(cols[2], 10),
                                    jbp: parseInt(cols[3], 10),
                                    fq: parseFloat(cols[4]),
                                    fdr: parseFloat(cols[5]),
                                    rawc: parseFloat(cols[6]),
                                });
                            }
                        }
                        setHicData(parsed.length > 0 ? parsed : null);
                    } else {
                        setHicData(null);
                    }
                  } catch {
                    setHicData(null);
                  }
                }

                setSampleDataState(sampleData);
                setInitialTracksDataState(tracksData);
                setError(null);
            } catch (err) {
                setError(err instanceof Error ? err.message : "Failed to load data");
                console.error("Error loading chromosome data:", err);
                if (globalLoading) {
                    finishLoading();
                }
            } finally {
                setLoading(false);
            }
        };

        fetchData();
    }, [sessionId, cellLine, chrId, startValue, endValue, sampleId, trackNames, normalize]);

    // All track names: initial + encode (by accession). For upload mode, derive from initialTracksDataState
    const allTrackNames = useMemo(() => {
        const encodeNames = addedTracks.filter(t => t.type === 'encode').map(t => t.id);
        const initialNames = initialTracksDataState
            ? Object.keys(initialTracksDataState.tracks)
            : (trackNames ?? []);
        return [...initialNames, ...encodeNames];
    }, [trackNames, initialTracksDataState, addedTracks]);

    // Merge initial tracks with encode tracks and compute beads
    const beads = useMemo(() => {
        if (sampleDataState.length === 0 || !initialTracksDataState) return [];
        const mergedTracks: Record<string, { data: number[] }> = {
            ...initialTracksDataState.tracks,
            ...encodeTracksDataState,
        };
        const mergedTracksResponse: TracksBinnedDataResponse = {
            ...initialTracksDataState,
            tracks: mergedTracks,
        };
        return matchBeadsToTracks(sampleDataState, mergedTracksResponse, allTrackNames);
    }, [sampleDataState, initialTracksDataState, encodeTracksDataState, allTrackNames]);

    // Formula score (track_extraction.ipynb): when must/not have tracks, compute composite score from raw data
    // Uses tracks_data.json raw values for example data (Calu3)
    const formulaResult = useMemo(() => {
        if ((trackIdsInMustBox.length === 0 && trackIdsInNotBox.length === 0) || beads.length === 0) return null;
        const getTrackKey = (track: { type: string; name?: string; id: string }) =>
            track.type === 'initial' ? (track.name ?? track.id) : track.id;
        const mergedRaw: Record<string, number[]> = { ...tracksRawDataState, ...encodeTracksRawDataState };
        const must: string[] = [];
        const not: string[] = [];
        const labels: Record<string, string> = {};
        for (const [boxIds, keys] of [[trackIdsInMustBox, must], [trackIdsInNotBox, not]] as const) {
            for (const boxId of boxIds) {
                const track = addedTracks.find(t => t.id === boxId);
                if (!track) continue;
                const key = getTrackKey(track);
                if (!mergedRaw[key]?.length) continue;
                keys.push(key);
                labels[key] = track.name ?? track.Target ?? key;
            }
        }
        if (must.length === 0 && not.length === 0) return null;
        const { score, excluded } = computeFormulaScore(mergedRaw, must, not);
        return {
            score: score && score.length === beads.length ? score : null,
            excluded: excluded.map(key => labels[key] ?? key),
        };
    }, [trackIdsInMustBox, trackIdsInNotBox, addedTracks, beads, tracksRawDataState, encodeTracksRawDataState]);

    const formulaScoreBeads = useMemo(() => {
        if (!formulaResult?.score) return null;
        // Gamma enhancement: score^gamma to amplify contrast (high values stand out)
        const gammaScore = formulaResult.score.map(s => Math.pow(s, gammaValue));
        return beads.map((bead, i) => ({
            ...bead,
            trackValues: [gammaScore[i]],
        }));
    }, [formulaResult, beads, gammaValue]);

    // Tell the user which tracks the composition could not use
    const excludedFormulaTracks = formulaResult?.excluded.join(', ') ?? '';
    useEffect(() => {
        if (!excludedFormulaTracks) return;
        message.warning(
            `${excludedFormulaTracks}: constant over this region, so it cannot show where the signal is enriched or depleted and is left out of the composition.`,
            8,
        );
    }, [excludedFormulaTracks]);

    const isFormulaMode = formulaScoreBeads != null;

    // When both boxes empty: apply gamma to original track values for pipeline display
    const beadsWithGamma = useMemo(() => {
        if (beads.length === 0) return beads;
        return beads.map(bead => ({
            ...bead,
            trackValues: bead.trackValues.map(v => Math.pow(Math.max(0, v), gammaValue)),
        }));
    }, [beads, gammaValue]);

    // Apply gamma to sample comparison beads so the left panel stays in sync with gamma slider
    const selectedSamplesDataWithGamma = useMemo(() => {
        if (gammaValue === 1) return selectedSamplesData;
        const result: { [key: string]: BeadData[] } = {};
        for (const [key, sampleBeads] of Object.entries(selectedSamplesData)) {
            result[key] = sampleBeads.map(bead => ({
                ...bead,
                trackValues: bead.trackValues.map(v => Math.pow(Math.max(0, v), gammaValue)),
            }));
        }
        return result;
    }, [selectedSamplesData, gammaValue]);

    // Process ENCODE tracks: the backend reads just this region of the remote bigWig
    useEffect(() => {
        const encodeTracks = addedTracks.filter(t => t.type === 'encode');
        if (encodeTracks.length === 0 || !initialTracksDataState) return;

        const processTrack = async (track: { id: string; Accession: string; Target?: string; trackUrl?: string; HREF?: string; url?: string }) => {
            const key = track.Accession || track.id;
            const url = buildEncodeTrackUrl(track);
            if (!url) {
                message.warning(`No track URL found for ${track.Target || track.id}`);
                return;
            }
            setEncodeTracksLoading(prev => new Set(prev).add(key));
            try {
                const result = await apiClient.processRemoteTrack({
                    url,
                    chrId,
                    start_value: startValue,
                    end_value: endValue,
                    track_name: key,
                    normalize,
                });
                if (result.tracks && result.tracks[key]) {
                    setEncodeTracksDataState(prev => ({
                        ...prev,
                        [key]: { data: result.tracks[key].data },
                    }));
                }
            } catch (err) {
                console.error(`Failed to process track ${key}:`, err);
                message.error(`Failed to load track ${track.Target || key}: ${err instanceof Error ? err.message : 'Unknown error'}`);
            } finally {
                setEncodeTracksLoading(prev => {
                    const next = new Set(prev);
                    next.delete(key);
                    return next;
                });
            }
        };

        encodeTracks.forEach(t => processTrack(t));
    }, [addedTracks, chrId, startValue, endValue, normalize, initialTracksDataState]);

    // Fetch raw data for ENCODE tracks in MUST/NOT boxes (needed for rule evaluation)
    useEffect(() => {
        const boxTrackIds = new Set([...trackIdsInMustBox, ...trackIdsInNotBox]);
        const encodeInBox = addedTracks.filter(t => t.type === 'encode' && boxTrackIds.has(t.id));
        if (encodeInBox.length === 0) return;
        const processRaw = async (track: { id: string; Accession: string; Target?: string; trackUrl?: string; HREF?: string; url?: string }) => {
            const key = track.Accession || track.id;
            const url = buildEncodeTrackUrl(track);
            if (!url) return;
            try {
                const result = await apiClient.processRemoteTrack({
                    url,
                    chrId,
                    start_value: startValue,
                    end_value: endValue,
                    track_name: key,
                    normalize: false,
                });
                if (result.tracks && result.tracks[key]) {
                    setEncodeTracksRawDataState(prev => ({
                        ...prev,
                        [key]: result.tracks[key].data,
                    }));
                }
            } catch (err) {
                console.error('Failed to load raw for rule eval:', err);
            }
        };
        encodeInBox.forEach(t => processRaw(t));
    }, [addedTracks, trackIdsInMustBox, trackIdsInNotBox, chrId, startValue, endValue]);

    // Finish global loading after 3D rendering is complete AND ranking is ready
    useEffect(() => {
        if (beads.length > 0 && globalLoading && !rankedSamplesLoading) {
            updateProgress(92, 'Rendering 3D visualization...');
            // Wait for Three.js to complete rendering (use requestAnimationFrame for next frame)
            requestAnimationFrame(() => {
                requestAnimationFrame(() => {
                    finishLoading();
                });
            });
        }
    }, [beads, globalLoading, rankedSamplesLoading, updateProgress, finishLoading]);

    // Fetch genes list from local CSV
    useEffect(() => {
        const fetchGenes = async () => {
            try {
                setGenesLoading(true);

                const genesCsvPath = '/Data/gene_list.csv';
                const response = await fetch(genesCsvPath);
                const csvText = await response.text();

                // Parse TSV
                const lines = csvText.trim().split('\n');
                const genesList: Gene[] = [];

                // Extract chromosome number from chrId (e.g., "chr8" -> "8")
                const chrNumber = chrId.replace('chr', '');

                for (let i = 1; i < lines.length; i++) {
                    const values = lines[i].split('\t');
                    const chromosome = values[0];
                    const start = parseInt(values[1]);
                    const end = parseInt(values[2]);
                    const orientation = values[3];
                    const symbol = values[4];

                    // Filter genes in the current region
                    if (chromosome === chrNumber && start < endValue && end > startValue) {
                        genesList.push({
                            symbol: symbol,
                            chromosome: chrId,
                            start: start,
                            end: end,
                            orientation: orientation,
                            length: end - start
                        });
                    }
                }

                setGenes(genesList);
            } catch (err) {
                console.error("Error loading genes:", err);
                setGenes([]);
            } finally {
                setGenesLoading(false);
            }
        };

        fetchGenes();
    }, [chrId, startValue, endValue]);

    // Calculate gene positions locally when selected gene or TSS mode changes (useMemo for smooth toggle)
    const genePositions = useMemo(() => {
        if (!selectedGene || !genes.length || !beads.length) {
            return [];
        }

        // Find the gene in the genes list
        const gene = genes.find(g => g.symbol === selectedGene);

        if (!gene) {
            console.warn(`Gene ${selectedGene} not found in genes list`);
            return [];
        }

        const res = effectiveResolution;
        const gene_begin = gene.start;
        const gene_end = gene.end;
        const orientation = gene.orientation;

        // Calculate gene bin indices (matching backend logic)
        const relative_begin = gene_begin - startValue;
        const relative_end = gene_end - startValue;

        const bin_start = Math.floor(Math.max(relative_begin, 0) / res);
        const bin_end = Math.floor(Math.max(relative_end, 0) / res) + 1;

        let gene_bins: number[];

        if (tssMode) {
            // TSS mode: get only the TSS position
            if (orientation === 'plus') {
                gene_bins = [bin_start];
            } else if (orientation === 'minus') {
                // For minus strand, TSS is at the end position
                const tss_bin = Math.floor(Math.max(relative_end, 0) / res);
                gene_bins = [tss_bin];
            } else {
                console.warn(`Unknown gene orientation: ${orientation}`);
                gene_bins = [bin_start];
            }
        } else {
            // Full gene mode: get all bins in gene region
            gene_bins = [];
            for (let i = bin_start; i <= bin_end; i++) {
                gene_bins.push(i);
            }
        }

        // Filter bins that exist in the beads array
        return gene_bins.filter(b => b >= 0 && b < beads.length);
    }, [selectedGene, tssMode, genes, beads, startValue, endValue, effectiveResolution]);

    // Calculate TSS position for filtering enhancer bins (always calculates TSS regardless of tssMode)
    const tssPosition = useMemo(() => {
        if (!selectedGene || !genes.length || !beads.length) return null;

        const gene = genes.find(g => g.symbol === selectedGene);
        if (!gene) return null;

        const res = effectiveResolution;
        const gene_begin = gene.start;
        const gene_end = gene.end;
        const orientation = gene.orientation;

        const relative_begin = gene_begin - startValue;
        const relative_end = gene_end - startValue;

        let tss_bin: number;
        if (orientation === 'plus') {
            tss_bin = Math.floor(Math.max(relative_begin, 0) / res);
        } else if (orientation === 'minus') {
            tss_bin = Math.floor(Math.max(relative_end, 0) / res);
        } else {
            tss_bin = Math.floor(Math.max(relative_begin, 0) / res);
        }

        // Check if the bin is valid
        if (tss_bin >= 0 && tss_bin < beads.length) {
            return tss_bin;
        }
        return null;
    }, [selectedGene, genes, beads, startValue, effectiveResolution]);

    // Fetch enhancer bins density from ChromHMM data (state="Enh")
    useEffect(() => {
        if (!chromHMMData.length) {
            setEnhancerBinsDensity([]);
            return;
        }

        setEnhancerBinsLoading(true);

        // Filter ChromHMM data for "Enh" state and convert to EnhancerBin format
        const enhancerBins = chromHMMData
            .filter(bin => bin.state === 'Enh')
            .map(bin => ({
                start: bin.bin_start,
                end: bin.bin_end,
                center: bin.center,
                length: bin.length,
                // The analysis measures the whole region; start/end are where it is drawn
                ...(bin.region_beads ? { beads: bin.region_beads } : {}),
            }));

        setEnhancerBinsDensity(enhancerBins);
        setEnhancerBinsLoading(false);
    }, [chromHMMData]);

    // Combine ChromHMM-derived and custom enhancer bins
    const allEnhancerBins = useMemo(() => {
        const combined = [...enhancerBinsDensity];
        // Add custom bins that don't already exist
        customEnhancerBins.forEach(customBin => {
            const exists = combined.some(
                bin => bin.start === customBin.start && bin.end === customBin.end
            );
            if (!exists) {
                combined.push(customBin);
            }
        });
        // Sort by start position
        return combined.sort((a, b) => a.start - b.start);
    }, [enhancerBinsDensity, customEnhancerBins]);

    // Filter enhancer bins that don't overlap with TSS bead position (only TSS, not entire gene region)
    const filteredEnhancerBins = useMemo(() => {
        if (!allEnhancerBins.length) return [];

        return allEnhancerBins
            .map((bin, idx) => ({ bin, originalIndex: idx }))
            .filter(({ bin }) => {
                // If no TSS position, keep all bins
                if (tssPosition === null) return true;

                // Check if this enhancer bin overlaps with TSS bead only
                const tssGenomicStart = startValue + (tssPosition * effectiveResolution);
                const tssGenomicEnd = tssGenomicStart + effectiveResolution;
                const overlapsWithTss = tssGenomicStart < bin.end && tssGenomicEnd > bin.start;

                // Keep bins that don't overlap with TSS
                return !overlapsWithTss;
            });
    }, [allEnhancerBins, tssPosition, startValue, effectiveResolution]);

    // Calculate enhancer bead indices
    useEffect(() => {
        if (!selectedEnhancerBins.length || !beads.length) {
            setEnhancerBeadIndices([]);
            return;
        }

        const indices: number[] = [];
        selectedEnhancerBins.forEach(binIdx => {
            const bin = allEnhancerBins[binIdx];
            if (bin) {
                // Find beads that overlap with this enhancer bin
                beads.forEach((_, beadIndex) => {
                    const genomicStart = startValue + (beadIndex * effectiveResolution);
                    const genomicEnd = genomicStart + effectiveResolution;

                    if (genomicStart < bin.end && genomicEnd > bin.start) {
                        indices.push(beadIndex);
                    }
                });
            }
        });

        setEnhancerBeadIndices(indices);
    }, [selectedEnhancerBins, allEnhancerBins, beads, startValue, effectiveResolution]);

    // Load ChromHMM CSV data (from upload session or static file)
    useEffect(() => {
        const parseChromHMMCsv = (csvText: string) => {
            const lines = csvText.trim().split('\n');
            const parsedData: ChromHMMBin[] = [];
            const statesSet = new Set<string>();
            for (let i = 1; i < lines.length; i++) {
                const line = lines[i];
                const regex = /,(?=(?:[^"]*"[^"]*")*[^"]*$)/;
                const values = line.split(regex).map(v => v.replace(/^"|"$/g, ''));
                if (values.length >= 7) {
                    const bin: ChromHMMBin = {
                        state: values[0].trim(),
                        rgb: values[1].trim(),
                        bin_start: parseInt(values[2], 10),
                        bin_end: parseInt(values[3], 10),
                        center: parseInt(values[4], 10),
                        bead_index: parseInt(values[5], 10),
                        length: parseInt(values[6], 10),
                    };
                    // Absent in files processed before regions were recorded
                    const regionBeads = (values[7] ?? '').trim().split(/\s+/).map(Number)
                        .filter(b => Number.isInteger(b) && b >= 0);
                    if (values[7]?.trim() && regionBeads.length) bin.region_beads = regionBeads;
                    parsedData.push(bin);
                    statesSet.add(bin.state);
                }
            }
            setChromHMMData(parsedData);
            setChromHMMStates(Array.from(statesSet).sort());
        };

        if (sessionId && uploadChromHMMCsv) {
            parseChromHMMCsv(uploadChromHMMCsv);
            return;
        }
        if (sessionId) return; // No chromHMM in session

        const loadChromHMMData = async () => {
            try {
                const csvPath = `/Data/Tracks/${cellLine}_${chrId}_${startValue}_${endValue}_all_chromhmm_bins.csv`;
                const response = await fetch(csvPath);
                if (!response.ok) throw new Error(`Failed to load CSV: ${response.status}`);
                const csvText = await response.text();
                parseChromHMMCsv(csvText);
            } catch (err) {
                console.error("Error loading ChromHMM data:", err);
            }
        };
        loadChromHMMData();
    }, [sessionId, uploadChromHMMCsv, cellLine, chrId, startValue, endValue]);

    // Calculate ChromHMM bead indices when state is selected
    useEffect(() => {
        if (!selectedChromHMMState || !chromHMMData.length) {
            setChromHMMBeadIndices([]);
            return;
        }

        const indices = chromHMMData
            .filter(bin => bin.state === selectedChromHMMState)
            .map(bin => bin.bead_index);

        const uniqueIndices = [...new Set(indices)];
        setChromHMMBeadIndices(uniqueIndices);
    }, [selectedChromHMMState, chromHMMData]);

    // Handle enhancer analysis
    const handleEnhancerAnalysis = async () => {
        // The promoter is the TSS bead whatever the display mode: genePositions[0] is the gene's
        // start bead when TSS mode is off, which is the 3' end of a minus-strand gene.
        if (!selectedEnhancerBins.length || tssPosition === null) {
            message.warning('Please select enhancer bins and a gene first');
            return;
        }

        try {
            setEnhancerAnalysisLoading(true);
            const response = await apiClient.enhancerPromoterAnalysis({
                cell_line: cellLine,
                chrId: chrId,
                start_value: startValue,
                end_value: endValue,
                sampleId: sampleId,
                enhancer_indices: selectedEnhancerBins,
                promoter_bead_indices: [tssPosition],
                resolution: effectiveResolution,
                regulation_threshold: regulationThreshold,
                enhancer_bins: allEnhancerBins,
                distanceMatrixBlob: uploadDistanceMatrixBlob || undefined,
            });

            setAnalysisData(response);
            setShowEnhancerAnalysis(true);

            // Process beads data - map bead_id to the k value with highest enrichment
            const mappedEnrichmentData: { [key: number]: number } = {};

            const chainBound = response.beads.filter((bead: BeadEnrichmentData) => bead.chain_bound);
            if (chainBound.length) {
                message.info(
                    `Bead ${chainBound.map((bead: BeadEnrichmentData) => bead.bead_id).join(', ')}: within the distance threshold of the promoter in every structure because of chain connectivity, so left out of the combinations.`,
                    8,
                );
            }

            response.beads.forEach((bead: BeadEnrichmentData) => {
                const beadId = bead.bead_id;
                // Proximity fixed by the chain: not part of any combination, so no k
                if (bead.chain_bound) return;
                // The backend assigns the most enriched size among those with enough supporting
                // structures; with none, the enrichment is too noisy to show a size.
                if (bead.low_support || bead.k_star == null) return;
                mappedEnrichmentData[beadId] = bead.k_star;
            });

            // Update analysis result rendering data
            setBeadEnrichmentData(mappedEnrichmentData);

            // Transform significant combinations to enhancer groups
            const combos: SignificantCombination[] = response.significant_combinations || [];
            const groups = combos.map((combo: SignificantCombination) => ({
                beadIndices: combo.bead_ids
            }));
            setEnhancerGroups(groups);
            setSignificantCombinations(combos);
            setCombinationStructureData({});
            setLoadingCombinationKey(null);
            setExpandedComboKeys([]);
            setSelectedSubtypeKeys(new Set());

            // Extract available k values from combinations (now k > 2 from backend)
            const kValues = Array.from(new Set<number>(combos.map((c: SignificantCombination) => c.k)))
                .sort((a, b) => a - b);
            setAvailableKValues(kValues);
            const maxK = kValues.length > 0 ? kValues[kValues.length - 1] : null;
            setExpandedKKeys(maxK !== null ? [`k-${maxK}`] : []); // Default expand only highest k group
            setSelectedKValues(maxK !== null ? [maxK] : []); // Default select only highest k value

            // Default select combinations from highest k only (other k values remain available to manually select)
            const defaultCombinationKeys = combos
                .map((combo: SignificantCombination, idx: number) => ({ combo, idx }))
                .filter(({ combo }) => maxK !== null && combo.k === maxK)
                .map(({ idx }) => `combo-${idx}`);
            setSelectedCombinationKeys(defaultCombinationKeys);
            setIsPromoterAnalysisActive(true);
            setShowAnalysisResult(true);
            message.success('Enhancer analysis completed');
        } catch (error) {
            console.error('Error performing enhancer analysis:', error);
            message.error('Failed to perform enhancer analysis');
        } finally {
            setEnhancerAnalysisLoading(false);
        }
    };

    // Handle bead click with toggle functionality and enhancer popup
    // Use selectedBeadIndex (not bead ref) so RadarPlot2D always gets fresh trackValues
    // when ENCODE tracks finish loading asynchronously
    const handleBeadClick = useCallback((_bead: BeadData, beadIndex: number) => {
        if (selectedBeadIndex === beadIndex) {
            setSelectedBeadIndex(null); // Deselect if clicking the same bead
            setPendingEnhancerBeadIndex(null);
        } else {
            setSelectedBeadIndex(beadIndex); // Select the new bead by index
            // Show popup to add to enhancer
            setPendingEnhancerBeadIndex(beadIndex);
        }
    }, [selectedBeadIndex]);

    // Helper to compute allEnhancerBins (same logic as useMemo) for finding bin index
    const computeAllEnhancerBins = useCallback((customBins: EnhancerBin[]) => {
        const combined = [...enhancerBinsDensity];
        customBins.forEach(customBin => {
            const exists = combined.some(
                bin => bin.start === customBin.start && bin.end === customBin.end
            );
            if (!exists) {
                combined.push(customBin);
            }
        });
        return combined.sort((a, b) => a.start - b.start);
    }, [enhancerBinsDensity]);

    // Handle confirm adding bead to enhancer
    const handleAddEnhancerConfirm = useCallback(() => {
        if (pendingEnhancerBeadIndex === null) return;

        // Calculate genomic coordinates for this bead
        const binStart = startValue + (pendingEnhancerBeadIndex * effectiveResolution);
        const binEnd = binStart + effectiveResolution;
        const center = Math.floor((binStart + binEnd) / 2);

        // Check if this enhancer bin already exists
        const existingBin = [...enhancerBinsDensity, ...customEnhancerBins].find(
            bin => bin.start === binStart && bin.end === binEnd
        );

        const selectBinDirectly = (binIndex: number) => {
            setSelectedEnhancerBins(prev =>
                prev.includes(binIndex) ? prev : [...prev, binIndex]
            );
        };

        if (existingBin) {
            message.info('Already in Enhancer Bins, selected');
            const bins = computeAllEnhancerBins(customEnhancerBins);
            const idx = bins.findIndex(b => b.start === binStart && b.end === binEnd);
            if (idx >= 0) {
                selectBinDirectly(idx);
            }
        } else {
            const newEnhancerBin: EnhancerBin = {
                start: binStart,
                end: binEnd,
                center: center,
                length: effectiveResolution
            };

            const oldBins = computeAllEnhancerBins(customEnhancerBins);
            const newBins = computeAllEnhancerBins([...customEnhancerBins, newEnhancerBin]);

            // Remap existing selected indices so they still point to the same
            // bins after the sorted array shifts, then append the new bin.
            setSelectedEnhancerBins(prev => {
                const remapped = prev
                    .map(oldIdx => {
                        const bin = oldBins[oldIdx];
                        if (!bin) return -1;
                        return newBins.findIndex(b => b.start === bin.start && b.end === bin.end);
                    })
                    .filter(idx => idx >= 0);

                const newIdx = newBins.findIndex(b => b.start === binStart && b.end === binEnd);
                if (newIdx >= 0 && !remapped.includes(newIdx)) {
                    remapped.push(newIdx);
                }
                return remapped;
            });

            setCustomEnhancerBins(prev => [...prev, newEnhancerBin]);
            message.success(`Enhancer bin added: ${binStart.toLocaleString()} - ${binEnd.toLocaleString()}, selected`);
        }

        setPendingEnhancerBeadIndex(null);
    }, [pendingEnhancerBeadIndex, startValue, effectiveResolution, enhancerBinsDensity, customEnhancerBins, computeAllEnhancerBins]);

    // Handle cancel adding bead to enhancer
    // Cancel undoes the click entirely: the bead drops its selected colour and size too.
    const handleAddEnhancerCancel = useCallback(() => {
        setPendingEnhancerBeadIndex(null);
        setSelectedBeadIndex(null);
    }, []);

    // Load sample data for comparison view
    useEffect(() => {
        if (!showSampleComparison || selectedSubtypeKeys.size === 0) return;

        const loadSamples = async () => {
            const samplesInfo = Array.from(selectedSubtypeKeys).map(key => {
                const resolved = resolveCombinationSampleKey(key, combinationStructureData);
                return resolved ? { key, ...resolved } : null;
            }).filter(info => info !== null);

            // Show loading state immediately for all samples we're about to load
            const keysToLoad = samplesInfo.filter(info => !selectedSamplesData[info.key]).map(info => info.key);
            if (keysToLoad.length > 0) {
                setLoadingSamples(prev => new Set([...prev, ...keysToLoad]));
            }

            // Load track data - from upload session (IndexedDB) or static files
            let tracksData: TracksBinnedDataResponse | null = null;
            let allSampleDataParsed: SampleData[] | null = null;

            try {
                if (sessionId) {
                    // Upload mode: load from IndexedDB
                    const session = await getUploadSession(sessionId);
                    if (!session) {
                        message.error('Upload session not found. Please upload again.');
                        setLoadingSamples(new Set());
                        return;
                    }
                    tracksData = {
                        cell_line: session.cellLine,
                        chrId: session.chrId,
                        start_value: session.startValue,
                        end_value: session.endValue,
                        bin_size: session.resolution,
                        normalized: normalize,
                        tracks: {},
                    };
                    for (const t of session.tracks) {
                        tracksData.tracks[t.name] = { data: t.data };
                    }
                    Object.assign(tracksData.tracks, encodeTracksDataState);

                    // Parse position CSV from session (same logic as main fetchData)
                    const positionLines = session.positionCsvText.trim().split('\n');
                    const headers = positionLines[0].toLowerCase().split(',').map((h) => h.trim());
                    const idCol = headers.find((h) => h === 'id' || h === 'pid') || headers[0];
                    const colIdx = (name: string) => headers.indexOf(name);
                    allSampleDataParsed = [];
                    for (let i = 1; i < positionLines.length; i++) {
                        const values = positionLines[i].split(',').map((v) => v.trim());
                        if (values.length < 9) continue;
                        const x = parseFloat(values[colIdx('x')] ?? values[6]);
                        const y = parseFloat(values[colIdx('y')] ?? values[7]);
                        const z = parseFloat(values[colIdx('z')] ?? values[8]);
                        allSampleDataParsed.push({
                            pid: parseInt(values[colIdx(idCol)] || values[0], 10),
                            cell_line: values[colIdx('cell_line')] || values[1],
                            chrId: values[colIdx('chrid')] || values[2],
                            sampleId: parseInt(values[colIdx('sampleid')] || values[3], 10),
                            start_value: parseInt(values[colIdx('start_value')] || values[4], 10),
                            end_value: parseInt(values[colIdx('end_value')] || values[5], 10),
                            x: Number.isFinite(x) ? x : 0,
                            y: Number.isFinite(y) ? y : 0,
                            z: Number.isFinite(z) ? z : 0,
                        });
                    }
                } else {
                    // Example mode: load from static files
                    const tracksJsonPath = `/Data/Tracks/${cellLine}_${chrId}_${startValue}_${endValue}_tracks_data.json`;
                    const tracksResponse = await fetch(tracksJsonPath);
                    const tracksJson = await tracksResponse.json();

                    tracksData = {
                        cell_line: cellLine,
                        chrId: chrId,
                        start_value: startValue,
                        end_value: endValue,
                        bin_size: tracksJson.region.bin_size,
                        normalized: normalize,
                        tracks: {}
                    };

                    for (const trackName of trackNames) {
                        if (tracksJson.tracks[trackName]) {
                            const trackDataValues = normalize
                                ? tracksJson.tracks[trackName].normalized
                                : tracksJson.tracks[trackName].raw;

                            tracksData.tracks[trackName] = {
                                data: trackDataValues
                            };
                        }
                    }
                    Object.assign(tracksData.tracks, encodeTracksDataState);
                }
            } catch (error) {
                console.error('Error loading tracks data:', error);
                setLoadingSamples(new Set());
                return;
            }

            if (!tracksData) {
                setLoadingSamples(new Set());
                return;
            }

            // Load data for samples that aren't already loaded
            const loadingKeys = new Set<string>();

            const loadPromises = samplesInfo.map(async (info) => {
                if (info && !selectedSamplesData[info.key]) {
                    loadingKeys.add(info.key);
                    try {
                        let sampleData: SampleData[];
                        if (sessionId && allSampleDataParsed) {
                            sampleData = allSampleDataParsed
                                .filter(d => d.sampleId === info.sampleId)
                                .sort((a, b) => a.start_value - b.start_value);
                        } else {
                            const positionCsvPath = `/Data/Example/${cellLine}_${chrId}_${startValue}_${endValue}_original_position.csv`;
                            const positionResponse = await fetch(positionCsvPath);
                            const positionText = await positionResponse.text();

                            const positionLines = positionText.trim().split('\n');
                            const allSampleData: SampleData[] = [];

                            for (let i = 1; i < positionLines.length; i++) {
                                const values = positionLines[i].split(',');
                                allSampleData.push({
                                    pid: parseInt(values[0]),
                                    cell_line: values[1],
                                    chrId: values[2],
                                    sampleId: parseInt(values[3]),
                                    start_value: parseInt(values[4]),
                                    end_value: parseInt(values[5]),
                                    x: parseFloat(values[6]),
                                    y: parseFloat(values[7]),
                                    z: parseFloat(values[8])
                                });
                            }
                            sampleData = allSampleData
                                .filter(d => d.sampleId === info.sampleId)
                                .sort((a, b) => a.start_value - b.start_value);
                        }

                        if (sampleData.length === 0) {
                            throw new Error(`No data found for sampleId: ${info.sampleId}`);
                        }

                        const beadsData = matchBeadsToTracks(sampleData, tracksData!, allTrackNames);
                        return { key: info.key, data: beadsData };
                    } catch (error) {
                        console.error(`Error loading sample ${info.sampleId}:`, error);
                        message.error(`Failed to load sample ${info.sampleId}`);
                        setLoadingSamples(prev => { const n = new Set(prev); n.delete(info.key); return n; });
                        return null;
                    } finally {
                        loadingKeys.delete(info.key);
                    }
                }
                return null;
            });

            setLoadingSamples(loadingKeys);

            const results = await Promise.all(loadPromises);
            const updates: { [key: string]: BeadData[] } = {};
            results.forEach(result => {
                if (result && result.data) {
                    updates[result.key] = result.data;
                }
            });

            if (Object.keys(updates).length > 0) {
                setSelectedSamplesData(prev => ({ ...prev, ...updates }));
            }
            // Do NOT clear loadingSamples here - each slot clears itself via onFirstPaint when 3D has painted
        };

        loadSamples();
    }, [sessionId, showSampleComparison, selectedSubtypeKeys, combinationStructureData, cellLine, chrId, startValue, endValue, trackNames, normalize, encodeTracksDataState, allTrackNames]);

    // Drag to resize the sample comparison drawer.
    //
    // The width is driven by the --comparison-width CSS variable and written straight to the DOM
    // rather than held in state: a setState per pointer event re-renders this whole panel and
    // every ChromosomeScene with it. Writes are coalesced into one per frame.
    const applyComparisonWidth = useCallback(() => {
        comparisonResizeRafRef.current = null;
        comparisonDrawerRef.current?.style.setProperty("--comparison-width", `${comparisonWidthPctRef.current}%`);
    }, []);

    // Callback ref so a remounted drawer keeps the width the user dragged it to
    const attachComparisonDrawer = useCallback((node: HTMLDivElement | null) => {
        comparisonDrawerRef.current = node;
        node?.style.setProperty("--comparison-width", `${comparisonWidthPctRef.current}%`);
    }, []);

    // The active styling is a class toggle and the drag cursor goes on <body>, so that starting
    // a drag costs no render. Pointer capture keeps the moves on the handle even as the cursor
    // travels over the canvases.
    const handleComparisonResizeStart = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
        e.preventDefault();
        e.stopPropagation();
        e.currentTarget.setPointerCapture(e.pointerId);
        isDraggingComparisonRef.current = true;
        e.currentTarget.classList.add("is-resizing");
        bodyStyleBeforeResizeRef.current = {
            cursor: document.body.style.cursor,
            userSelect: document.body.style.userSelect,
        };
        document.body.style.cursor = "col-resize";
        document.body.style.userSelect = "none";
    }, []);

    const handleComparisonResizeMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
        if (!isDraggingComparisonRef.current) return;
        const rect = viewerContainerRef.current?.getBoundingClientRect();
        if (!rect || rect.width === 0) return;
        const pct = ((e.clientX - rect.left) / rect.width) * 100;
        comparisonWidthPctRef.current = Math.min(COMPARISON_MAX_WIDTH_PCT, Math.max(COMPARISON_MIN_WIDTH_PCT, pct));
        if (comparisonResizeRafRef.current == null) {
            comparisonResizeRafRef.current = requestAnimationFrame(applyComparisonWidth);
        }
    }, [applyComparisonWidth]);

    const restoreBodyAfterResize = useCallback(() => {
        const prev = bodyStyleBeforeResizeRef.current;
        if (!prev) return;
        bodyStyleBeforeResizeRef.current = null;
        document.body.style.cursor = prev.cursor;
        document.body.style.userSelect = prev.userSelect;
    }, []);

    const handleComparisonResizeEnd = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
            e.currentTarget.releasePointerCapture(e.pointerId);
        }
        isDraggingComparisonRef.current = false;
        e.currentTarget.classList.remove("is-resizing");
        if (comparisonResizeRafRef.current != null) {
            cancelAnimationFrame(comparisonResizeRafRef.current);
            comparisonResizeRafRef.current = null;
        }
        applyComparisonWidth();
        restoreBodyAfterResize();
    }, [applyComparisonWidth, restoreBodyAfterResize]);

    // Unmounting mid-drag would otherwise leave the resize cursor stuck on <body>
    useEffect(() => () => {
        if (comparisonResizeRafRef.current != null) cancelAnimationFrame(comparisonResizeRafRef.current);
        restoreBodyAfterResize();
    }, [restoreBodyAfterResize]);

    // Handle show sample comparison button click
    const handleShowSampleComparison = useCallback(() => {
        if (selectedSubtypeKeys.size === 0) {
            message.warning('Please select at least one sample');
            return;
        }

        setShowSampleComparison(true);
    }, [selectedSubtypeKeys]);

    // Load combination structure analysis when user expands a combo node
    // Combinations whose sample rows just replaced the "Loading..." row. Their rows get an entrance
    // animation, but only briefly: the tree is virtualised and remounts rows as they scroll back
    // into view, so a permanent class would replay the animation on every scroll.
    const [justLoadedComboKeys, setJustLoadedComboKeys] = useState<Set<string>>(new Set());
    const markComboJustLoaded = useCallback((comboKey: string) => {
        setJustLoadedComboKeys(prev => new Set(prev).add(comboKey));
        window.setTimeout(() => {
            setJustLoadedComboKeys(prev => {
                const next = new Set(prev);
                next.delete(comboKey);
                return next;
            });
        }, 700);
    }, []);

    const loadCombinationStructure = useCallback(async (comboKey: string, beadIds: number[]) => {
        if (tssPosition === null) return;
        setLoadingCombinationKey(comboKey);
        try {
            const response = await apiClient.combinationStructureAnalysis({
                cell_line: cellLine,
                chrId: chrId,
                start_value: startValue,
                end_value: endValue,
                bead_ids: beadIds,
                promoter_bead_indices: [tssPosition],
                enhancer_indices: selectedEnhancerBins,
                enhancer_bins: allEnhancerBins,
                resolution: effectiveResolution,
                regulation_threshold: regulationThreshold,
                distanceMatrixBlob: uploadDistanceMatrixBlob || undefined,
            });
            setCombinationStructureData(prev => ({ ...prev, [comboKey]: response }));
            markComboJustLoaded(comboKey);
        } catch (error) {
            console.error("Combination structure analysis failed:", error);
            message.error("Failed to load structure analysis");
            setCombinationStructureData(prev => ({ ...prev, [comboKey]: null }));
        } finally {
            setLoadingCombinationKey(null);
        }
    }, [cellLine, chrId, startValue, endValue, tssPosition, selectedEnhancerBins, allEnhancerBins, uploadDistanceMatrixBlob, regulationThreshold, markComboJustLoaded]);

    // Track table functions
    const handleSearch = (selectedKeys: any[], confirm: any, dataIndex: string) => {
        confirm();
        setSearchText(selectedKeys[0]);
        setSearchedColumn(dataIndex);
    };

    const handleReset = (clearFilters: any) => {
        clearFilters();
        setSearchText('');
        setSearchedColumn('');
        setTableKey(prev => prev + 1);
    };

    const getColumnSearchProps = (dataIndex: string) => ({
        filterDropdown: ({ setSelectedKeys, selectedKeys, confirm, clearFilters, close }: any) => (
            <div
                style={{
                    padding: 8,
                }}
                onKeyDown={(e) => e.stopPropagation()}
            >
                <Input
                    ref={searchInput}
                    placeholder={`Search ${dataIndex}`}
                    value={selectedKeys[0]}
                    onChange={(e) => setSelectedKeys(e.target.value ? [e.target.value] : [])}
                    onPressEnter={() => handleSearch(selectedKeys, confirm, dataIndex)}
                    style={{
                        marginBottom: 8,
                        display: 'block',
                    }}
                />
                <Space>
                    <Button
                        type="primary"
                        variant="outlined"
                        onClick={() => handleSearch(selectedKeys, confirm, dataIndex)}
                        icon={<SearchOutlined />}
                        size="small"
                        style={{
                            width: 90,
                        }}
                    >
                        Search
                    </Button>
                    <Button
                        onClick={() => clearFilters && handleReset(clearFilters)}
                        size="small"
                        style={{
                            width: 90,
                        }}
                    >
                        Reset
                    </Button>
                    <Button
                        type="link"
                        size="small"
                        onClick={() => {
                            close();
                        }}
                    >
                        close
                    </Button>
                </Space>
            </div>
        ),
        filterIcon: (filtered: boolean) => (
            <SearchOutlined
                style={{
                    margin: 0,
                    color: filtered ? '#00d9ff' : undefined,
                }}
            />
        ),
        onFilter: (value: any, record: any) =>
            record[dataIndex].toString().toLowerCase().includes(value.toLowerCase()),
        filterDropdownProps: {
            onOpenChange(open: boolean) {
                if (open) {
                    setTimeout(() => searchInput.current?.select(), 100);
                }
            },
        },
        render: (text: string) =>
            searchedColumn === dataIndex ? (
                <span style={{ backgroundColor: '#ffc069', padding: 0 }}>
                    {text}
                </span>
            ) : (
                text
            ),
    });

    const trackTableColumns = [
        {
            title: "Biosample",
            dataIndex: "Biosample",
            key: "Biosample",
            width: 150,
            sorter: (a: any, b: any) => a.Biosample.localeCompare(b.Biosample),
            sortDirections: ["ascend" as const, "descend" as const],
            ...getColumnSearchProps('Biosample'),
        },
        {
            title: "AssayType",
            dataIndex: "AssayType",
            key: "AssayType",
            width: 150,
            sorter: (a: any, b: any) => a.AssayType.localeCompare(b.AssayType),
            sortDirections: ["ascend" as const, "descend" as const],
            ...getColumnSearchProps('AssayType'),
        },
        {
            title: "Target",
            dataIndex: "Target",
            key: "Target",
            width: 150,
            sorter: (a: any, b: any) => a.Target.localeCompare(b.Target),
            sortDirections: ["ascend" as const, "descend" as const],
            ...getColumnSearchProps('Target'),
        },
        {
            title: "BioRep",
            dataIndex: "BioRep",
            key: "BioRep",
            width: 150,
            sorter: (a: any, b: any) => a.BioRep.localeCompare(b.BioRep),
            sortDirections: ["ascend" as const, "descend" as const],
            ...getColumnSearchProps('BioRep'),
        },
        {
            title: "TechRep",
            dataIndex: "TechRep",
            key: "TechRep",
            width: 150,
            sorter: (a: any, b: any) => a.TechRep.localeCompare(b.TechRep),
            sortDirections: ["ascend" as const, "descend" as const],
            ...getColumnSearchProps('TechRep'),
        },
        {
            title: "OutputType",
            dataIndex: "OutputType",
            key: "OutputType",
            width: 150,
            sorter: (a: any, b: any) => a.OutputType.localeCompare(b.OutputType),
            sortDirections: ["ascend" as const, "descend" as const],
            ...getColumnSearchProps('OutputType'),
        },
        {
            title: "Format",
            dataIndex: "Format",
            key: "Format",
            width: 150,
            sorter: (a: any, b: any) => a.Format.localeCompare(b.Format),
            sortDirections: ["ascend" as const, "descend" as const],
            ...getColumnSearchProps('Format'),
        },
        {
            title: "Lab",
            dataIndex: "Lab",
            key: "Lab",
            width: 150,
            sorter: (a: any, b: any) => a.Lab.localeCompare(b.Lab),
            sortDirections: ["ascend" as const, "descend" as const],
            ...getColumnSearchProps('Lab'),
        },
        {
            title: "Accession",
            dataIndex: "Accession",
            key: "Accession",
            width: 150,
            sorter: (a: any, b: any) => a.Accession.localeCompare(b.Accession),
            sortDirections: ["ascend" as const, "descend" as const],
            ...getColumnSearchProps('Accession'),
        },
        {
            title: "Experiment",
            dataIndex: "Experiment",
            key: "Experiment",
            width: 150,
            sorter: (a: any, b: any) => a.Experiment.localeCompare(b.Experiment),
            sortDirections: ["ascend" as const, "descend" as const],
            ...getColumnSearchProps('Experiment'),
        },
    ];

    const trackTableProcessing = (_key: string, data: string) => {
        const rows = data.split('\n').filter(row => row.trim() !== '');
        const headers = rows[0].split('\t');
        const targetColumns = [
            'Biosample', 'AssayType', 'Target', 'BioRep', 'TechRep', 'OutputType', 'Format', 'Lab', 'Accession', 'Experiment', 'HREF', 'trackUrl', 'url'
        ];

        return rows.slice(1).map((row, index) => {
            const columns = row.split('\t');

            const dataObj: any = targetColumns.reduce((acc: any, col, _i) => {
                const colIndex = headers.indexOf(col);
                if (colIndex !== -1) {
                    acc[col] = columns[colIndex];
                }
                return acc;
            }, {});

            return {
                key: index + 1,
                ...dataObj
            };
        }).filter(obj => Object.keys(obj).length > 1);
    };

    // Rows are keyed by Accession so tracks already imported show up ticked (and locked - remove
    // them from the track tags) every time the table is reopened. selectedTrackData holds only the
    // new picks, which is what OK adds and counts.
    const importedAccessions = new Set(addedTracks.filter(t => t.type === 'encode').map(t => t.Accession));
    const rowSelection = {
        selectedRowKeys: [...importedAccessions, ...selectedTrackData.map(t => t.Accession)],
        onChange: (_selectedRowKeys: React.Key[], selectedRows: any[]) => {
            setSelectedTrackData(selectedRows.filter(row => row && !importedAccessions.has(row.Accession)));
        },
        getCheckboxProps: (row: any) => ({ disabled: importedAccessions.has(row.Accession) }),
        preserveSelectedRowKeys: true,
        fixed: 'left' as const,
    };

    const trackItems = [
        {
            key: '1',
            label: 'ENCODE Signals - ChIP'
        },
        {
            key: '2',
            label: 'ENCODE Signals - Other'
        }
    ];

    const onClickTrackItem = ({ key }: { key: string }) => {
        setTrackKey(key);
        setTrackDataSource([]);
        setTrackTableModalVisible(true); // Open modal immediately

        // ENCODE Signals - ChIP
        if (key === '1') {
            fetch('https://raw.githubusercontent.com/igvteam/igv-data/refs/heads/main/data/encode/GRCh38.signals.chip.txt')
                .then(response => {
                    if (!response.ok) {
                        throw new Error('Network response was not ok');
                    }
                    return response.text();
                })
                .then(data => {
                    setTrackDataSource(trackTableProcessing(key, data));
                })
                .catch(error => {
                    console.error('Error fetching data:', error);
                    message.error('Failed to fetch track data');
                    setTrackTableModalVisible(false); // Close modal on error
                });
        }

        // ENCODE Signals - Other
        if (key === '2') {
            fetch('https://raw.githubusercontent.com/igvteam/igv-data/refs/heads/main/data/encode/GRCh38.signals.other.txt')
                .then(response => {
                    if (!response.ok) {
                        throw new Error('Network response was not ok');
                    }
                    return response.text();
                })
                .then(data => {
                    setTrackDataSource(trackTableProcessing(key, data));
                })
                .catch(error => {
                    console.error('Error fetching data:', error);
                    message.error('Failed to fetch track data');
                    setTrackTableModalVisible(false); // Close modal on error
                });
        }
    };

    const closeTrackTableModal = () => {
        setTrackTableModalVisible(false);
        setSelectedTrackData([]);
        setSearchedColumn('');
        setSearchText('');
        setTableKey(prev => prev + 1);
    };

    const confirmTrackSelection = () => {
        if (selectedTrackData.length > 0) {
            // Add new tracks, avoiding duplicates by checking Accession
            const existingAccessions = new Set(addedTracks.map(t => t.Accession));
            const newTracks = selectedTrackData.filter(t => !existingAccessions.has(t.Accession)).map(t => ({
                ...t,
                type: 'encode',
                id: t.Accession
            }));

            if (newTracks.length > 0) {
                setAddedTracks([...addedTracks, ...newTracks]);
                message.success(`${newTracks.length} track(s) added`);
            } else {
                message.info('All selected tracks are already added');
            }
            // TODO: Handle track selection (e.g., add to visualization)
        }
        closeTrackTableModal();
    };

    const removeTrack = (trackId: string) => {
        const trackToRemove = addedTracks.find(t => t.id === trackId);
        if (trackToRemove && trackToRemove.type === 'initial') {
            message.warning('Cannot remove initial tracks');
            return;
        }
        setAddedTracks(addedTracks.filter(t => t.id !== trackId));
        setTrackIdsInMustBox(prev => prev.filter(id => id !== trackId));
        setTrackIdsInNotBox(prev => prev.filter(id => id !== trackId));
        message.info('Track removed');
    };

    const toggleTrackVisibility = (trackId: string) => {
        setDisabledTrackIds(prev => {
            const newSet = new Set(prev);
            if (newSet.has(trackId)) {
                newSet.delete(trackId);
            } else {
                newSet.add(trackId);
                setTrackIdsInMustBox(prev => prev.filter(id => id !== trackId));
                setTrackIdsInNotBox(prev => prev.filter(id => id !== trackId));
            }
            return newSet;
        });
    };

    // Calculate enabled track indices for all tracks (initial + encode, used by ChromosomePipeline and RadarPlot2D)
    const enabledTrackIndices = useMemo(() => {
        return addedTracks
            .map((track, index) => ({ index, id: track.id }))
            .filter(item => !disabledTrackIds.has(item.id))
            .map(item => item.index);
    }, [addedTracks, disabledTrackIds]);

    // Pipeline display: use formula score beads when must/not have tracks, else gamma-enhanced original beads
    const pipelineBeads = isFormulaMode ? formulaScoreBeads : beadsWithGamma;
    const pipelineEnabledTrackIndices = isFormulaMode ? [0] : enabledTrackIndices;

    // These lists feed always-mounted controls in the panel, so building them inline meant
    // rebuilding every option element on every render - and any state change re-renders this
    // whole panel. Select's children API is worse still: antd re-walks the child elements each
    // time, so the ranked samples list now goes through the options prop instead.
    const rankedSampleOptions = useMemo(
        () => rankedSamples.map((entry) => ({
            value: entry.sampleId,
            title: `Sample ${entry.sampleId} ${entry.pearson == null ? "N/A" : `${(entry.pearson * 100).toFixed(2)}%`}`,
            label: (
                <div
                    style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        gap: "8px",
                        width: "100%",
                    }}
                >
                    <span style={{ color: "rgba(255,255,255,0.9)" }}>
                        Sample {entry.sampleId}
                    </span>
                    <span style={{ color: "rgba(148, 163, 184, 0.95)", fontVariantNumeric: "tabular-nums" }}>
                        {entry.pearson == null ? "N/A" : `${(entry.pearson * 100).toFixed(2)}%`}
                    </span>
                </div>
            ),
        })),
        [rankedSamples]
    );

    const geneOptions = useMemo(
        () => genes.map((gene) => ({
            label: gene.symbol,
            value: gene.symbol,
            start: gene.start,
            end: gene.end,
        })),
        [genes]
    );

    const chromHMMOptions = useMemo(
        () => chromHMMStates.map((state) => ({
                                        label: state,
                                        value: state,
                                    })),
        [chromHMMStates]
    );

    // Membership test that ran once per bin inside the render loop below
    const customEnhancerBinKeys = useMemo(
        () => new Set(customEnhancerBins.map((cb) => `${cb.start}:${cb.end}`)),
        [customEnhancerBins]
    );

    // This builds a React element for every combination and every sample row beneath it. As an
    // IIFE inside the JSX it ran on every render of this panel - including the ones a bead hover
    // triggers - and handed the Tree a fresh array each time. The Tree has no height, so antd
    // does not virtualise it, and with defaultExpandAll that means re-rendering every node.
    const combinationTreeData = useMemo<TreeDataNode[]>(() => {
        const groupedByK: Record<number, Array<{ combo: SignificantCombination, originalIdx: number }>> = {};
        significantCombinations.forEach((combo, idx) => {
            if (!groupedByK[combo.k]) groupedByK[combo.k] = [];
            groupedByK[combo.k].push({ combo, originalIdx: idx });
        });

        return availableKValues.map(k => {
            const combos = groupedByK[k] || [];
            combos.sort((a, b) => b.combo.global_percentage - a.combo.global_percentage);

            return {
                title: (
                    <span style={{ fontSize: "12px", fontWeight: "bold", color: "#fff" }}>
                        k={k} <span style={{ fontWeight: "normal", color: "rgba(255,255,255,0.65)" }}>({combos.length} combinations)</span>
                    </span>
                ),
                key: `k-${k}`,
                children: combos.map(({ combo, originalIdx }) => {
                    const comboKey = `combo-${originalIdx}`;
                    const structure = combinationStructureData[comboKey];
                    const isLoading = loadingCombinationKey === comboKey;

                    let children: TreeDataNode[] = [];
                    if (isLoading) {
                        children = [{
                            key: `${comboKey}-loading`,
                            title: <span style={{ fontSize: "11px", color: "rgba(255,255,255,0.65)", display: "flex", alignItems: "center" }}><Spin size="small" style={{ marginRight: "6px" }} />Loading...</span>,
                            checkable: false,
                        }];
                    } else if (structure?.success && structure.sample_count > 0 && structure.subtypes) {
                        const totalSamples = structure.sample_count;
                        const sampleRows = [
                            ...structure.subtypes.map((st, stIdx) => ({
                                key: `${comboKey}-subtype-${stIdx}`,
                                sampleId: st.medoid_sample_index,
                                detail: `(${st.sample_count} samples, ${totalSamples > 0 ? ((st.sample_count / totalSamples) * 100).toFixed(2) : "0"}%)`,
                                isOutlier: false,
                                stabilityLabel: st.stability_label,
                                stability: st.stability,
                            })),
                            ...(structure.outlier_sample_indices ?? []).map(sampleId => ({
                                key: `${comboKey}-outlier-${sampleId}`,
                                sampleId,
                                detail: null,
                                isOutlier: true,
                                stabilityLabel: undefined,
                                stability: undefined,
                            })),
                        ];
                        const justLoaded = justLoadedComboKeys.has(comboKey);
                        const subtypeNodes: TreeDataNode[] = sampleRows.map(({ key: subtypeKey, sampleId, detail, isOutlier, stabilityLabel, stability }, rowIdx) => {
                            const isSelected = selectedSubtypeKeys.has(subtypeKey);
                            return {
                                key: subtypeKey,
                                className: justLoaded ? "subtype-selectable-node subtype-node-enter" : "subtype-selectable-node",
                                // Rows cascade in one after another rather than all at once
                                style: justLoaded ? { animationDelay: `${Math.min(rowIdx, 8) * 35}ms` } : undefined,
                                title: (
                                    <span
                                        className="subtype-row-wrapper"
                                        style={{
                                            fontSize: "11px",
                                            color: "rgba(255,255,255,0.85)",
                                            display: "table",
                                            tableLayout: "fixed",
                                            width: "100%",
                                            cursor: "pointer",
                                        }}
                                        onClick={(e) => {
                                            e.stopPropagation();
                                            setSelectedSubtypeKeys(prev => {
                                                const next = new Set(prev);
                                                if (next.has(subtypeKey)) {
                                                    next.delete(subtypeKey);
                                                } else {
                                                    if (next.size >= 3) {
                                                        message.warning('Maximum 3 samples can be selected at once').then();
                                                        return prev;
                                                    }
                                                    next.add(subtypeKey);
                                                }
                                                return next;
                                            });
                                        }}
                                    >
                                        <span style={{ display: "table-cell", verticalAlign: "middle", overflow: "hidden", paddingRight: "8px" }}>
                                            <span style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                                                <FileSearchOutlined style={{ color: "rgba(255,255,255,0.65)", flexShrink: 0 }} />
                                                {sampleId}
                                                {detail && <span style={{ color: "rgba(255,255,255,0.65)" }}>{detail}</span>}
                                                {isOutlier && <OutlierTag />}
                                                <StabilityTag label={stabilityLabel} score={stability} />
                                            </span>
                                        </span>
                                        <span style={{ display: "table-cell", width: "22px", verticalAlign: "middle", textAlign: "right" }}>
                                            {isSelected && <CheckOutlined style={{ color: "#00d9ff" }} />}
                                        </span>
                                    </span>
                                ),
                                checkable: false,
                            };
                        });
                        children = subtypeNodes;
                    } else if (structure && !structure.success) {
                        children = [{
                            key: `${comboKey}-error`,
                            title: <span style={{ fontSize: "11px", color: "rgba(255,165,0,0.9)" }}>{structure.message || "No data"}</span>,
                            checkable: false,
                        }];
                    } else if (structure?.success && structure.sample_count === 0) {
                        children = [{
                            key: `${comboKey}-empty`,
                            title: <span style={{ fontSize: "11px", color: "rgba(255,255,255,0.65)" }}>{structure.message || "No samples match this combination"}</span>,
                            checkable: false,
                        }];
                    }

                    return {
                        title: (
                            <span style={{ fontSize: "11px", color: "rgba(255,255,255,0.85)" }}>
                                Beads: [{combo.bead_ids.join(', ')}]
                                <span style={{ marginLeft: "8px", color: "#00d9ff" }}>
                                    {combo.count} ({combo.global_percentage.toFixed(2)}%)
                                </span>
                            </span>
                        ),
                        key: comboKey,
                        isLeaf: false,
                        children: children.length > 0 ? children : undefined,
                        checkable: true,
                    } as TreeDataNode;
                }),
            } as TreeDataNode;
        });
    }, [significantCombinations, availableKValues, combinationStructureData, loadingCombinationKey, selectedSubtypeKeys, justLoadedComboKeys]);

    if (error) {
        return (
            <div
                style={{
                    width: "100%",
                    height: "100vh",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    background: "#0a1929",
                }}
            >
                <div style={{ color: "#ff4444", fontSize: "18px" }}>Error: {error}</div>
            </div>
        );
    }

    return (
        <div ref={viewerContainerRef} style={{ width: "100%", height: "100%", position: "relative", minHeight: 0, overflow: "hidden" }}>
            {/* Main View */}
            <div style={{ width: "100%", height: "100%", position: "relative", minHeight: 0 }}>
                {showCloseButton && onClose && (
                    <div
                        style={{
                            position: "absolute",
                            top: "8px",
                            right: "8px",
                            zIndex: 1001,
                            cursor: "pointer",
                            color: "rgba(255,255,255,0.8)",
                            fontSize: "18px",
                            width: "20px",
                            height: "20px",
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "center",
                            borderRadius: "4px",
                            background: "rgba(30, 41, 59, 0.9)",
                        }}
                        onClick={onClose}
                        onMouseEnter={(e) => {
                            e.currentTarget.style.background = "rgba(100, 116, 139, 0.6)";
                            e.currentTarget.style.color = "#fff";
                        }}
                        onMouseLeave={(e) => {
                            e.currentTarget.style.background = "rgba(30, 41, 59, 0.9)";
                            e.currentTarget.style.color = "rgba(255,255,255,0.8)";
                        }}
                    >
                        <CloseOutlined style={{ fontSize: 10 }} />
                    </div>
                )}
                {loading && showCloseButton ? (
                    /* Comparison panel: defer Canvas mount until loaded - avoids WebGL init during layout animation */
                    <div
                        style={{
                            width: "100%",
                            height: "100%",
                            display: "flex",
                            flexDirection: "column",
                            alignItems: "center",
                            justifyContent: "center",
                            background: "#0a1929",
                        }}
                    >
                        <div className="loading-indicator-3d" />
                        <div style={{ marginTop: "14px", color: "rgba(255,255,255,0.7)", fontSize: "13px" }}>
                            Loading 3D structure...
                        </div>
                    </div>
                ) : (
                <>
                {loading && !showCloseButton && (
                    <div
                        style={{
                            position: "absolute",
                            inset: 0,
                            zIndex: 1000,
                            display: "flex",
                            flexDirection: "column",
                            alignItems: "center",
                            justifyContent: "center",
                            background: "#0a1929",
                        }}
                    >
                        <div className="loading-indicator-3d" />
                        <div style={{ marginTop: "14px", color: "rgba(255,255,255,0.7)", fontSize: "13px" }}>
                            Loading 3D structure...
                        </div>
                    </div>
                )}
                <Canvas
                    camera={{ position: [0, 0, 100], fov: 60, near: 0.1, far: 10000 }}
                    // isolation keeps drei's <Html> labels (z-index up to 220, portalled into this
                    // wrapper) from painting over the comparison drawer.
                    style={{ background: "#0a1929", width: "100%", height: "100%", isolation: "isolate" }}
                    // The heaviest scene on screen; it was redrawing at 60fps even while idle.
                    frameloop="demand"
                >
                    <ChromosomeScene
                        beads={beads}
                        selectedBeadIndex={selectedBeadIndex}
                        onBeadClick={handleBeadClick}
                        onBeadHover={(idx) => setHoveredBead(idx != null ? { viewKey: panelViewKey, beadIndex: idx } : null)}
                        hoveredBeadIndex={hoveredBead?.viewKey === panelViewKey ? hoveredBead.beadIndex : null}
                        genePositions={genePositions}
                        enhancerBeadIndices={enhancerBeadIndices}
                        chromHMMBeadIndices={chromHMMBeadIndices}
                        showCombinationRings={showAnalysisResult}
                        beadEnrichmentData={beadEnrichmentData}
                        enhancerGroups={enhancerGroups}
                        significantCombinations={significantCombinations}
                        hoveredRing={hoveredRing?.viewKey === panelViewKey ? hoveredRing : null}
                        setHoveredRing={(ring) => setHoveredRing(ring ? { viewKey: panelViewKey, ...ring } : null)}
                        selectedCombinationKeys={selectedCombinationKeys}
                        enabledTrackIndices={enabledTrackIndices}
                        pipelineBeads={pipelineBeads}
                        pipelineEnabledTrackIndices={pipelineEnabledTrackIndices}
                        pipelineTrackColorOverride={isFormulaMode ? FORMULA_PIPELINE_TRACK_COLOR : undefined}
                        trackNames={allTrackNames}
                        pipelineOpacity={pipelineOpacity}
                        pendingEnhancerBeadIndex={pendingEnhancerBeadIndex}
                        onAddEnhancerConfirm={handleAddEnhancerConfirm}
                        onAddEnhancerCancel={handleAddEnhancerCancel}
                        tssPosition={tssPosition}
                        highlightedTADRange={highlightedTADByView[panelViewKey] || null}
                    />
                </Canvas>

                {/* Bead distance heatmap - bottom right corner (below control panel) */}
                <BeadDistanceHeatmap
                    beads={beads}
                    hoveredBeadIndex={hoveredBead?.viewKey === panelViewKey ? hoveredBead.beadIndex : null}
                    viewKey={panelViewKey}
                    highlightedTAD={highlightedTADByView[panelViewKey]}
                    onTADClick={(vk, tad) => setHighlightedTADByView((prev) => {
                        if (!tad) {
                            const next = { ...prev };
                            delete next[vk];
                            return next;
                        }
                        return { ...prev, [vk]: tad };
                    })}
                    hicData={hicData}
                    startValue={startValue}
                    endValue={endValue}
                    binSize={initialTracksDataState?.bin_size ?? 5000}
                    visible={showHeatmap}
                />
                </>
                )}
            {/* Sample Comparison Panel - overlay with transform, resizable 30%-50% of main view width */}
            {selectedSubtypeKeys.size > 0 && (
                <div
                    ref={attachComparisonDrawer}
                    className="sample-comparison-drawer"
                    style={{
                        position: "absolute",
                        left: 0,
                        top: 0,
                        bottom: 0,
                        minWidth: "200px",
                        zIndex: 10,
                        transform: showSampleComparison ? "translateX(0)" : "translateX(-100%)",
                        transition: "transform 0.4s cubic-bezier(0.32, 0.72, 0, 1)",
                        display: "flex",
                        flexDirection: "column",
                        background: "#0a1929",
                        borderRight: "2px solid rgba(100, 116, 139, 0.5)",
                        boxShadow: "4px 0 24px rgba(0,0,0,0.3)",
                    }}
                >
                    {/* Close button */}
                    <div style={{
                        padding: "8px",
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        borderBottom: "1px solid rgba(100, 116, 139, 0.3)",
                        background: "rgba(30, 41, 59, 0.8)"
                    }}>
                        <span style={{ color: "#fff", fontSize: "12px", fontWeight: "bold" }}>
                            Sample Comparison
                        </span>
                        <Button
                            size="small"
                            onClick={() => setShowSampleComparison(false)}
                            style={{
                                fontSize: "10px",
                                padding: "0 8px",
                                height: "22px",
                            }}
                        >
                            Close
                        </Button>
                    </div>

                    {/* Sample views grid */}
                    {Array.from(selectedSubtypeKeys).map((key, index) => {
                        const resolved = resolveCombinationSampleKey(key, combinationStructureData);
                        if (!resolved) return null;

                        const { comboIdx, sampleId, isOutlier } = resolved;
                        const comboKey = `combo-${comboIdx}`;

                        const sampleBeads = selectedSamplesDataWithGamma[key];
                        const isLoading = loadingSamples.has(key);

                        // Get the specific combination for this sample
                        const combo = significantCombinations[comboIdx];

                        // Filter enhancer indices to only those belonging to this combination's beads
                        const comboEnhancerBeadIndices = combo
                            ? enhancerBeadIndices.filter(idx => combo.bead_ids.includes(idx))
                            : [];

                        // Only show this combination's orbit ring
                        const comboOnlyKeys = [comboKey];

                        return (
                            <div
                                key={key}
                                style={{
                                    flex: 1,
                                    minHeight: 0,
                                    borderBottom: index < selectedSubtypeKeys.size - 1 ? "1px solid rgba(100, 116, 139, 0.3)" : "none",
                                    position: "relative",
                                    background: "#0a1929",
                                    width: "100%",
                                }}
                            >
                                {/* Sample label with combination info */}
                                <div style={{
                                    position: "absolute",
                                    top: "5px",
                                    left: "5px",
                                    right: "5px",
                                    zIndex: 10,
                                    background: "rgba(30, 41, 59, 0.9)",
                                    padding: "4px 8px",
                                    borderRadius: "4px",
                                    fontSize: "10px",
                                    color: "#fff",
                                    pointerEvents: "none",
                                    display: "flex",
                                    flexDirection: "row",
                                    alignItems: "center",
                                    justifyContent: "space-between",
                                    gap: "8px",
                                }}>
                                    <span style={{ display: "flex", alignItems: "center", gap: "6px", flexShrink: 0, whiteSpace: "nowrap" }}>
                                        Sample {sampleId}
                                        {isOutlier && <OutlierTag />}
                                    </span>
                                    {combo && (
                                        <span style={{
                                            color: "rgba(255,255,255,0.65)",
                                            minWidth: 0,
                                            overflow: "hidden",
                                            textOverflow: "ellipsis",
                                            whiteSpace: "nowrap",
                                            textAlign: "right",
                                        }}>
                                            k={combo.k} · Beads: [{combo.bead_ids.join(', ')}]
                                        </span>
                                    )}
                                </div>

                                {/* Canvas pre-mounted so WebGL is ready when data arrives; beads update triggers instant re-render */}
                                <div style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }}>
                                    <Canvas
                                        camera={{ position: [0, 0, 100], fov: 60, near: 0.1, far: 10000 }}
                                        style={{ width: "100%", height: "100%", background: "#0a1929", isolation: "isolate" }}
                                        resize={COMPARISON_CANVAS_RESIZE}
                                        // Without this each comparison canvas redraws at 60fps forever, even idle.
                                        frameloop="demand"
                                    >
                                        <ChromosomeScene
                                            beads={sampleBeads ?? []}
                                            selectedBeadIndex={null}
                                            onBeadClick={() => { }}
                                            onBeadHover={(idx) => setHoveredBead(idx != null ? { viewKey: key, beadIndex: idx } : null)}
                                            hoveredBeadIndex={hoveredBead?.viewKey === key ? hoveredBead.beadIndex : null}
                                            genePositions={genePositions}
                                            enhancerBeadIndices={comboEnhancerBeadIndices}
                                            chromHMMBeadIndices={chromHMMBeadIndices}
                                            showCombinationRings={showAnalysisResult}
                                            beadEnrichmentData={beadEnrichmentData}
                                            trackNames={allTrackNames}
                                                enhancerGroups={enhancerGroups}
                                                significantCombinations={significantCombinations}
                                                hoveredRing={hoveredRing?.viewKey === key ? hoveredRing : null}
                                                setHoveredRing={(ring) => setHoveredRing(ring ? { viewKey: key, ...ring } : null)}
                                                selectedCombinationKeys={comboOnlyKeys}
                                                enabledTrackIndices={enabledTrackIndices}
                                                pipelineOpacity={pipelineOpacity}
                                                pendingEnhancerBeadIndex={null}
                                                onAddEnhancerConfirm={() => { }}
                                                onAddEnhancerCancel={() => { }}
                                                tssPosition={tssPosition}
                                                highlightedTADRange={highlightedTADByView[key] || null}
                                                onFirstPaint={() => setLoadingSamples(prev => { const n = new Set(prev); n.delete(key); return n; })}
                                            />
                                    </Canvas>
                                    {sampleBeads && sampleBeads.length > 0 && (
                                        <BeadDistanceHeatmap
                                            beads={sampleBeads}
                                            size={100}
                                            hoveredBeadIndex={hoveredBead?.viewKey === key ? hoveredBead.beadIndex : null}
                                            viewKey={key}
                                            highlightedTAD={highlightedTADByView[key]}
                                            onTADClick={(vk, tad) => setHighlightedTADByView((prev) => {
                                                if (!tad) {
                                                    const next = { ...prev };
                                                    delete next[vk];
                                                    return next;
                                                }
                                                return { ...prev, [vk]: tad };
                                            })}
                                            hicData={hicData}
                                            startValue={startValue}
                                            endValue={endValue}
                                            binSize={initialTracksDataState?.bin_size ?? 5000}
                                            visible={showHeatmap}
                                        />
                                    )}
                                </div>

                                {/* Loading overlay - shown while fetching; Canvas initializes underneath */}
                                {isLoading && (
                                    <div style={{
                                        position: "absolute",
                                        inset: 0,
                                        zIndex: 5,
                                        display: "flex",
                                        flexDirection: "column",
                                        alignItems: "center",
                                        justifyContent: "center",
                                        background: "#0a1929",
                                    }}>
                                        <div className="loading-indicator-3d" />
                                        <span style={{ marginTop: "8px", fontSize: "10px", color: "rgba(255,255,255,0.7)" }}>
                                            Loading...
                                        </span>
                                    </div>
                                )}

                                {/* No data overlay - when loading finished but no beads */}
                                {!isLoading && (!sampleBeads || sampleBeads.length === 0) && (
                                    <div style={{
                                        position: "absolute",
                                        inset: 0,
                                        zIndex: 5,
                                        display: "flex",
                                        alignItems: "center",
                                        justifyContent: "center",
                                        background: "#0a1929",
                                    }}>
                                        <span style={{ fontSize: "10px", color: "rgba(255,255,255,0.5)" }}>No data</span>
                                    </div>
                                )}
                            </div>
                        );
                    })}

                    {/* Right-edge drag handle: resizes the drawer between 30% and 50%.
                        Only mounted while open - the closed drawer is translated off-screen and
                        its right edge would otherwise leave a grab strip on the main view. */}
                    {showSampleComparison && (
                    <div
                        className="comparison-resize-handle"
                        onPointerDown={handleComparisonResizeStart}
                        onPointerMove={handleComparisonResizeMove}
                        onPointerUp={handleComparisonResizeEnd}
                        onPointerCancel={handleComparisonResizeEnd}
                        style={{
                            position: "absolute",
                            top: 0,
                            bottom: 0,
                            // Offsets are measured from the padding box, i.e. the inner edge of the
                            // 2px borderRight; -(10/2 + 2/2) centers the handle on the border itself.
                            right: "-6px",
                            width: "10px",
                            zIndex: 30,
                            cursor: "col-resize",
                            touchAction: "none",
                        }}
                    />
                    )}
                </div>
            )}

            {/* Right side: operation controls + radar plot - overlay on main view */}
            <div
                    className={showCloseButton ? "control-panel-fade-in panel-scroll" : "panel-scroll"}
                    style={{
                        position: "absolute",
                        top: "10px",
                        right: "10px",
                        width: `${VIEWER_RIGHT_PANEL_WIDTH_PX}px`,
                        display: "flex",
                        flexDirection: "column",
                        gap: "10px",
                        alignItems: "stretch",
                        zIndex: 1000,
                        maxHeight: "calc(100vh - 20px)",
                        overflowY: controlsAnimating ? "hidden" : "auto",
                    }}
                >
                {/* Gene Selector / Operation controls */}
                <div
                    className="panel-scroll"
                    style={{
                        width: "100%",
                        boxSizing: "border-box",
                        background: "rgba(30, 41, 59, 0.95)",
                        border: "1px solid rgba(100, 116, 139, 0.5)",
                        color: "#fff",
                        padding: "10px",
                        borderRadius: "8px",
                        maxHeight: "calc(100vh - 240px)",
                        overflowY: controlsAnimating ? "hidden" : "auto",
                    }}
                >
                    {/* Always visible: the sample picker. Everything below it collapses. */}
                    {(rankedSamplesLoading || rankedSamples.length > 0) && (
                        <div>
                            <ConfigProvider
                                theme={{
                                    components: {
                                        Select: {
                                            colorBgContainer: "rgba(55, 65, 81, 0.9)",
                                            colorBorder: "rgba(100, 116, 139, 0.6)",
                                            colorText: "rgba(255, 255, 255, 0.85)",
                                            colorTextPlaceholder: "rgba(255, 255, 255, 0.45)",
                                            colorIcon: "rgba(255, 255, 255, 0.45)",
                                            optionSelectedBg: "rgba(59, 130, 246, 0.25)",
                                            optionActiveBg: "rgba(148, 163, 184, 0.2)",
                                            colorBgElevated: "rgba(30, 41, 59, 0.98)",
                                        },
                                    },
                                }}
                            >
                                <Select<number>
                                    size="small"
                                    value={sampleId}
                                    loading={rankedSamplesLoading}
                                    style={{ width: "100%" }}
                                    suffixIcon={<DownOutlined style={{ color: "rgba(255, 255, 255, 0.45)" }} />}
                                    placeholder="Select sample"
                                    showSearch
                                    optionFilterProp="title"
                                    onChange={(nextSampleId) => {
                                        const next = new URLSearchParams(searchParams);
                                        next.set("sampleId", String(nextSampleId));
                                        setSearchParams(next, { replace: true });
                                    }}
                                    notFoundContent={rankedSamplesLoading ? <Spin size="small" /> : "No ranked samples"}
                                    options={rankedSampleOptions}
                                >
                                </Select>
                            </ConfigProvider>
                        </div>
                    )}

                    <div className={controlsExpanded ? "overlay-collapse" : "overlay-collapse overlay-collapse--hidden"}>
                    {/* Side gutter: the collapse clips overflow, and slider handles at 0/100% poke past the edge */}
                    <div style={{ margin: "0 -8px", padding: "0 8px" }}>
                    <div style={{ marginTop: rankedSamplesLoading || rankedSamples.length > 0 ? "12px" : 0, paddingTop: rankedSamplesLoading || rankedSamples.length > 0 ? "12px" : 0, borderTop: rankedSamplesLoading || rankedSamples.length > 0 ? "1px solid #444" : "none" }}>
                    {/* Tracks Button - ENCODE always visible; track tags hidden in upload mode when no tracks were uploaded */}
                    <div style={{ marginBottom: "12px", paddingBottom: "12px", borderBottom: "1px solid #444" }}>
                        <ConfigProvider
                            theme={{
                                components: {
                                    Button: {
                                        defaultBg: "rgba(55, 65, 81, 0.9)",
                                        defaultBorderColor: "rgba(100, 116, 139, 0.6)",
                                        defaultColor: "rgba(255, 255, 255, 0.85)",
                                        defaultHoverBg: "rgba(71, 85, 105, 0.95)",
                                        defaultHoverBorderColor: "rgba(148, 163, 184, 0.7)",
                                        defaultHoverColor: "rgba(255, 255, 255, 0.95)",
                                        defaultActiveBg: "rgba(51, 65, 85, 0.95)",
                                        defaultActiveBorderColor: "rgba(148, 163, 184, 0.7)",
                                        defaultActiveColor: "rgba(255, 255, 255, 0.95)",
                                    }
                                }
                            }}
                        >
                            <Dropdown
                                menu={{
                                    items: trackItems,
                                    onClick: onClickTrackItem,
                                }}
                                placement="bottomLeft"
                            >
                                <Button size='small' style={{ width: "100%" }}>
                                    ENCODE Tracks
                                </Button>
                            </Dropdown>
                        </ConfigProvider>

                        {/* Display track tags: hide in upload mode when no tracks were uploaded */}
                        {(() => {
                            const hasUploadedTracks = !sessionId || (initialTracksDataState && Object.keys(initialTracksDataState.tracks).length > 0);
                            return hasUploadedTracks && addedTracks.length > 0;
                        })() && (() => {
                            const hexToRgba = (hex: string, alpha: number) => {
                                const r = parseInt(hex.slice(1, 3), 16);
                                const g = parseInt(hex.slice(3, 5), 16);
                                const b = parseInt(hex.slice(5, 7), 16);
                                return `rgba(${r}, ${g}, ${b}, ${alpha})`;
                            };
                            const renderTrackTag = (track: any, draggable: boolean, removeFromBox?: (trackId: string) => void, sourceBox?: 'must' | 'not') => {
                                const isDisabled = disabledTrackIds.has(track.id);
                                const isEncodeLoading = track.type === 'encode' && encodeTracksLoading.has(track.id);
                                const baseColor = track.type === 'initial' ? track.color : getTrackColor(track.Target || track.AssayType, addedTracks.indexOf(track));
                                const bgColor = isDisabled
                                    ? 'rgba(100, 100, 100, 0.3)'
                                    : hexToRgba(baseColor, 0.7);
                                const borderColor = isDisabled ? '#666' : baseColor;
                                const textColor = isDisabled ? 'rgba(255, 255, 255, 0.4)' : '#fff';
                                const closable = removeFromBox ? true : (track.type !== 'initial');
                                const onClose = removeFromBox ? () => removeFromBox(track.id) : () => removeTrack(track.id);
                                const closeIconSize = removeFromBox ? 8 : 10;
                                const closeIcon = closable ? (
                                    <CloseOutlined style={{ fontSize: closeIconSize, color: 'white' }} />
                                ) : undefined;
                                const tagStyles = closable
                                    ? { icon: { fontSize: closeIconSize, lineHeight: '20px', height: '20px', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', verticalAlign: 'middle', color: 'white' } as React.CSSProperties }
                                    : undefined;
                                const canDrag = draggable || !!sourceBox;
                                return (
                                    <Tag
                                        key={track.id}
                                        closable={closable}
                                        closeIcon={closeIcon}
                                        styles={tagStyles}
                                        onClose={onClose}
                                        onClick={removeFromBox ? undefined : () => toggleTrackVisibility(track.id)}
                                        draggable={canDrag}
                                        onDragStart={canDrag ? (e) => {
                                            e.dataTransfer.setData('trackId', track.id);
                                            if (sourceBox) e.dataTransfer.setData('fromBox', sourceBox);
                                            else e.dataTransfer.setData('fromBox', 'list');
                                            e.dataTransfer.effectAllowed = 'move';
                                        } : undefined}
                                        style={{
                                            fontSize: "10px",
                                            margin: 0,
                                            padding: "0 4px",
                                            lineHeight: "20px",
                                            display: "inline-flex",
                                            alignItems: "center",
                                            backgroundColor: bgColor,
                                            color: textColor,
                                            borderColor: borderColor,
                                            borderWidth: '1px',
                                            borderStyle: isDisabled ? 'dashed' : 'solid',
                                            maxWidth: "100%",
                                            overflow: "hidden",
                                            textOverflow: "ellipsis",
                                            whiteSpace: "nowrap",
                                            flex: "0 1 auto",
                                            cursor: canDrag ? "grab" : (removeFromBox ? "default" : "pointer"),
                                            opacity: isDisabled ? 0.6 : 1,
                                            transition: "all 0.2s ease"
                                        }}
                                        title={removeFromBox
                                            ? `Drag to other box or out to remove. ${isDisabled ? '[Hidden] ' : ''}${isEncodeLoading ? '[Loading...] ' : ''}${track.type === 'initial' ? `Initial: ${track.name}` : `${track.Biosample} - ${track.Target || track.AssayType} (${track.Accession})`}`
                                            : (draggable
                                                ? `Drag to box below (${isDisabled ? '[Hidden] ' : ''}${isEncodeLoading ? '[Loading...] ' : ''}${track.type === 'initial' ? `Initial: ${track.name}` : `${track.Biosample} - ${track.Target || track.AssayType} (${track.Accession})`})`
                                                : `${isDisabled ? '[Hidden] ' : ''}${isEncodeLoading ? '[Loading...] ' : ''}${track.type === 'initial' ? `Initial: ${track.name}` : `${track.Biosample} - ${track.Target || track.AssayType} (${track.Accession})`} (Click to ${isDisabled ? 'show' : 'hide'})`)}
                                    >
                                        {isEncodeLoading ? (
                                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', height: '20px' }}>
                                                <LoadingOutlined style={{ fontSize: 10, color: '#00d9ff', flexShrink: 0 }} spin />
                                                <span style={{ lineHeight: '20px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{track.Target || track.Accession}</span>
                                            </span>
                                        ) : track.type === 'initial'
                                            ? track.name
                                            : `${track.Biosample?.substring(0, 6)}...-${(track.Target || track.AssayType)?.substring(0, 6)}`
                                        }
                                    </Tag>
                                );
                            };
                            const createDropHandler = (boxKey: 'must' | 'not') => (e: React.DragEvent) => {
                                e.preventDefault();
                                const trackId = e.dataTransfer.getData('trackId');
                                const fromBox = e.dataTransfer.getData('fromBox') as 'must' | 'not' | 'list' | '';
                                if (!trackId) return;
                                if (disabledTrackIds.has(trackId)) return;
                                if (fromBox === 'must' || fromBox === 'not') {
                                    if (fromBox === boxKey) return;
                                    if (fromBox === 'must') setTrackIdsInMustBox(prev => prev.filter(id => id !== trackId));
                                    else setTrackIdsInNotBox(prev => prev.filter(id => id !== trackId));
                                } else {
                                    if (trackIdsInMustBox.includes(trackId) || trackIdsInNotBox.includes(trackId)) return;
                                }
                                if (boxKey === 'must') setTrackIdsInMustBox(prev => [...prev, trackId]);
                                else setTrackIdsInNotBox(prev => [...prev, trackId]);
                            };
                            return (
                                <>
                                    <div
                                        className="panel-scroll"
                                        style={{
                                            marginTop: "8px",
                                            maxHeight: "200px",
                                            overflowY: "auto",
                                            display: "flex",
                                            flexWrap: "wrap",
                                            gap: "6px",
                                            width: "100%"
                                        }}
                                        onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; }}
                                        onDrop={(e) => {
                                            e.preventDefault();
                                            const trackId = e.dataTransfer.getData('trackId');
                                            const fromBox = e.dataTransfer.getData('fromBox') as 'must' | 'not' | 'list' | '';
                                            if (!trackId || fromBox !== 'must' && fromBox !== 'not') return;
                                            if (fromBox === 'must') setTrackIdsInMustBox(prev => prev.filter(id => id !== trackId));
                                            else setTrackIdsInNotBox(prev => prev.filter(id => id !== trackId));
                                        }}
                                    >
                                        {addedTracks.map((track) => {
                                            const inBox = trackIdsInMustBox.includes(track.id) || trackIdsInNotBox.includes(track.id);
                                            const isDisabled = disabledTrackIds.has(track.id);
                                            const draggable = !inBox && !isDisabled;
                                            return renderTrackTag(track, draggable);
                                        })}
                                    </div>
                                    {/* Preset selector between tags and boxes */}
                                    <div style={{ marginTop: "10px", marginBottom: "4px" }}>
                                        <ConfigProvider
                                            theme={{
                                                components: {
                                                    Select: {
                                                        fontSize: 14,
                                                        colorBgContainer: "rgba(55, 65, 81, 0.9)",
                                                        colorBgElevated: "rgba(45, 55, 72, 0.98)",
                                                        colorBorder: "rgba(100, 116, 139, 0.6)",
                                                        colorText: "rgba(255, 255, 255, 0.85)",
                                                        colorTextPlaceholder: "rgba(255, 255, 255, 0.45)",
                                                        colorIcon: "rgba(255, 255, 255, 0.45)",
                                                        optionSelectedBg: "rgba(100, 116, 139, 0.4)",
                                                        optionActiveBg: "rgba(100, 116, 139, 0.25)",
                                                        selectorBg: "rgba(55, 65, 81, 0.9)",
                                                    }
                                                }
                                            }}
                                        >
                                            <Select
                                                key={allFormulas.map(f => f.key).join(',')}
                                                placeholder="Select a functional formula"
                                                size="small"
                                                value={selectedPreset}
                                                allowClear
                                                suffixIcon={<DownOutlined style={{ color: "rgba(255, 255, 255, 0.45)" }} />}
                                                onClear={() => {
                                                    setSelectedPreset(null);
                                                    setTrackIdsInMustBox([]);
                                                    setTrackIdsInNotBox([]);
                                                }}
                                                onChange={(v: string | null) => {
                                                    if (!v) return;
                                                    const preset = allFormulas.find(p => p.key === v);
                                                    if (!preset) return;
                                                    const mustIds = preset.must.map(n => findTrackIdByName(addedTracks, n)).filter(Boolean) as string[];
                                                    const notIds = preset.not.map(n => findTrackIdByName(addedTracks, n)).filter(Boolean) as string[];
                                                    setTrackIdsInMustBox(mustIds);
                                                    setTrackIdsInNotBox(notIds);
                                                    setSelectedPreset(v);
                                                }}
                                                style={{ width: "100%" }}
                                                options={allFormulas.map(p => ({ value: p.key, label: p.label }))}
                                                optionRender={(opt) => {
                                                    const p = allFormulas.find(x => x.key === opt.value);
                                                    const isCustom = p && p.key.startsWith('custom_');
                                                    return (
                                                        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", width: "100%", gap: "8px" }}>
                                                            <div style={{ flex: 1, minWidth: 0 }}>
                                                                <div style={{ fontWeight: 600 }}>{opt.label}</div>
                                                                {p && <div style={{ fontSize: 10, opacity: 0.8 }}>{p.formula}</div>}
                                                            </div>
                                                            {isCustom && (
                                                                <span
                                                                    role="button"
                                                                    tabIndex={-1}
                                                                    onClick={(e) => {
                                                                        e.stopPropagation();
                                                                        e.preventDefault();
                                                                        setCustomFormulas(prev => prev.filter(f => f.key !== p!.key));
                                                                        if (selectedPreset === p!.key) {
                                                                            setSelectedPreset(null);
                                                                            setTrackIdsInMustBox([]);
                                                                            setTrackIdsInNotBox([]);
                                                                        }
                                                                    }}
                                                                    onMouseDown={(e) => e.stopPropagation()}
                                                                    style={{ padding: "2px", cursor: "pointer", color: "rgba(255,255,255,0.5)", flexShrink: 0 }}
                                                                    onMouseEnter={(e) => { e.currentTarget.style.color = "rgba(255, 107, 107, 0.9)"; }}
                                                                    onMouseLeave={(e) => { e.currentTarget.style.color = "rgba(255,255,255,0.5)"; }}
                                                                >
                                                                    <CloseOutlined style={{ fontSize: 12 }} />
                                                                </span>
                                                            )}
                                                        </div>
                                                    );
                                                }}
                                            />
                                        </ConfigProvider>
                                    </div>
                                    {/* MUST / NOT drop boxes below tags */}
                                    <div style={{
                                        marginTop: "8px",
                                        display: "grid",
                                        gridTemplateColumns: "1fr 1fr",
                                        gap: "8px",
                                        width: "100%"
                                    }}>
                                    {(['must', 'not'] as const).map((boxKey) => {
                                        const ids = boxKey === 'must' ? trackIdsInMustBox : trackIdsInNotBox;
                                        const boxTracks = ids
                                            .map(id => addedTracks.find(t => t.id === id))
                                            .filter(Boolean) as any[];
                                        const isMust = boxKey === 'must';
                                        const boxStyle: React.CSSProperties = {
                                            minHeight: "44px",
                                            padding: "6px",
                                            gap: "3px",
                                            borderRadius: "4px",
                                            display: "flex",
                                            flexWrap: "wrap",
                                            alignContent: "flex-start",
                                            position: "relative" as const,
                                            overflow: "hidden",
                                            border: isMust
                                                ? "1px dashed rgba(0, 217, 255, 0.5)"
                                                : "1px dashed rgba(255, 107, 107, 0.5)",
                                            background: isMust
                                                ? "rgba(0, 217, 255, 0.08)"
                                                : "rgba(255, 107, 107, 0.08)",
                                        };
                                        return (
                                            <div
                                                key={boxKey}
                                                onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; }}
                                                onDrop={createDropHandler(boxKey)}
                                                style={boxStyle}
                                            >
                                                <span style={{
                                                    position: "absolute",
                                                    left: "50%",
                                                    top: "50%",
                                                    transform: "translate(-50%, -50%)",
                                                    fontSize: "15px",
                                                    fontWeight: 600,
                                                    opacity: 0.12,
                                                    pointerEvents: "none",
                                                    userSelect: "none",
                                                    color: isMust ? "rgba(0, 217, 255, 1)" : "rgba(255, 107, 107, 1)",
                                                }}>
                                                    {isMust ? "MUST" : "NOT"}
                                                </span>
                                                {boxTracks.map((track) => {
                                                    const removeFromBox = (trackId: string) => {
                                                        if (boxKey === 'must') setTrackIdsInMustBox(prev => prev.filter(id => id !== trackId));
                                                        else setTrackIdsInNotBox(prev => prev.filter(id => id !== trackId));
                                                    };
                                                    return (
                                                        <span key={track.id} style={{ display: "inline-block", lineHeight: 0, verticalAlign: "top" }}>
                                                            {renderTrackTag(track, false, removeFromBox, boxKey)}
                                                        </span>
                                                    );
                                                })}
                                            </div>
                                        );
                                    })}
                                    </div>
                                    {/* Add formula button - enabled only when MUST or NOT has at least one tag */}
                                    <div style={{ marginTop: "8px" }}>
                                        <ConfigProvider
                                            theme={{
                                                components: {
                                                    Button: {
                                                        defaultBg: "rgba(55, 65, 81, 0.9)",
                                                        defaultBorderColor: "rgba(100, 116, 139, 0.6)",
                                                        defaultColor: "rgba(255, 255, 255, 0.85)",
                                                        defaultHoverBg: "rgba(71, 85, 105, 0.95)",
                                                        defaultHoverBorderColor: "rgba(148, 163, 184, 0.7)",
                                                        defaultHoverColor: "rgba(255, 255, 255, 0.95)",
                                                        defaultActiveBg: "rgba(51, 65, 85, 0.95)",
                                                        defaultActiveBorderColor: "rgba(148, 163, 184, 0.7)",
                                                        defaultActiveColor: "rgba(255, 255, 255, 0.95)",
                                                    }
                                                }
                                            }}
                                        >
                                            <Button
                                                size="small"
                                                disabled={trackIdsInMustBox.length === 0 && trackIdsInNotBox.length === 0}
                                                onClick={() => {
                                                    setAddFormulaName('');
                                                    setShowAddFormulaModal(true);
                                                }}
                                                style={{ width: "100%" }}
                                            >
                                                Add
                                            </Button>
                                        </ConfigProvider>
                                    </div>
                                    <ConfigProvider
                                        theme={{
                                            components: {
                                                Modal: {
                                                    contentBg: "rgba(30, 41, 59, 0.98)",
                                                    headerBg: "rgba(30, 41, 59, 0.98)",
                                                    titleColor: "rgba(255, 255, 255, 0.9)",
                                                    colorText: "rgba(255, 255, 255, 0.85)",
                                                    colorIcon: "rgba(255, 255, 255, 0.6)",
                                                    colorIconHover: "rgba(255, 255, 255, 0.9)",
                                                },
                                                Button: {
                                                    defaultBg: "rgba(55, 65, 81, 0.9)",
                                                    defaultBorderColor: "rgba(100, 116, 139, 0.6)",
                                                    defaultColor: "rgba(255, 255, 255, 0.85)",
                                                    defaultHoverBg: "rgba(71, 85, 105, 0.95)",
                                                    defaultHoverBorderColor: "rgba(148, 163, 184, 0.7)",
                                                    defaultHoverColor: "rgba(255, 255, 255, 0.95)",
                                                    defaultActiveBg: "rgba(51, 65, 85, 0.95)",
                                                    defaultActiveBorderColor: "rgba(148, 163, 184, 0.7)",
                                                    defaultActiveColor: "rgba(255, 255, 255, 0.95)",
                                                    colorPrimary: "rgba(96, 165, 180, 0.95)",
                                                    colorPrimaryHover: "rgba(110, 180, 195, 0.95)",
                                                    primaryColor: "rgba(30, 41, 59, 0.95)",
                                                },
                                                Input: {
                                                    colorBgContainer: "rgba(55, 65, 81, 0.9)",
                                                    colorBorder: "rgba(100, 116, 139, 0.6)",
                                                    colorText: "rgba(255, 255, 255, 0.85)",
                                                    colorTextPlaceholder: "rgba(255, 255, 255, 0.45)",
                                                    activeBorderColor: "rgba(96, 165, 180, 0.8)",
                                                    hoverBorderColor: "rgba(148, 163, 184, 0.7)",
                                                },
                                            }
                                        }}
                                    >
                                        <Modal
                                            className="add-formula-modal"
                                            title="Add Custom Formula"
                                            open={showAddFormulaModal}
                                            onCancel={() => setShowAddFormulaModal(false)}
                                            footer={
                                                <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px" }}>
                                                    <Button onClick={() => setShowAddFormulaModal(false)}>Cancel</Button>
                                                    <Button
                                                        type="primary"
                                                        disabled={!addFormulaName.trim()}
                                                        onClick={() => {
                                                            const name = addFormulaName.trim();
                                                            if (!name) return;
                                                            const mustNames = trackIdsInMustBox.map(id => addedTracks.find(t => t.id === id)).filter(Boolean).map(t => getTrackNameForFormula(t!)).filter(Boolean);
                                                            const notNames = trackIdsInNotBox.map(id => addedTracks.find(t => t.id === id)).filter(Boolean).map(t => getTrackNameForFormula(t!)).filter(Boolean);
                                                            let formulaStr = '';
                                                            if (mustNames.length > 0) formulaStr = mustNames.join(' ∩ ');
                                                            if (notNames.length > 0) formulaStr += (formulaStr ? ' \\ ' : '') + notNames.join(' \\ ');
                                                            const newKey = `custom_${Date.now()}`;
                                                            const newFormula: FormulaItem = { key: newKey, label: name, formula: formulaStr, must: mustNames, not: notNames };
                                                            setCustomFormulas(prev => [...prev, newFormula]);
                                                            setSelectedPreset(newKey);
                                                            setShowAddFormulaModal(false);
                                                        }}
                                                    >
                                                        Confirm
                                                    </Button>
                                                </div>
                                            }
                                            styles={{
                                                mask: { backgroundColor: "rgba(0, 0, 0, 0.65)" },
                                                header: { background: "rgba(30, 41, 59, 0.98)", color: "rgba(255, 255, 255, 0.9)" },
                                                body: { background: "rgba(30, 41, 59, 0.98)" },
                                                footer: { background: "rgba(30, 41, 59, 0.98)" },
                                            }}
                                        >
                                            <Input
                                                value={addFormulaName}
                                                style={{ marginTop: "5px", marginBottom: "5px" }}
                                                onChange={(e) => setAddFormulaName(e.target.value)}
                                                placeholder="Enter formula name"
                                            />
                                        </Modal>
                                    </ConfigProvider>
                                    {/* Gamma slider: controls original tracks when boxes empty, formula score when boxes have values */}
                                    <div style={{ marginTop: "10px" }}>
                                        <div style={{
                                            display: "flex",
                                            justifyContent: "space-between",
                                            alignItems: "center",
                                            marginBottom: "4px"
                                        }}>
                                            <span style={{ fontSize: "11px", color: "rgba(255,255,255,0.7)" }}>
                                                Gamma
                                            </span>
                                            <span style={{ fontSize: "11px", color: "rgba(255,255,255,0.5)" }}>
                                                {gammaValue}
                                            </span>
                                        </div>
                                        <ConfigProvider
                                            theme={{
                                                components: {
                                                    Slider: {
                                                        trackBg: "rgba(96, 165, 180, 0.6)",
                                                        trackHoverBg: "rgba(96, 165, 180, 0.8)",
                                                        railBg: "rgba(100, 116, 139, 0.4)",
                                                        railHoverBg: "rgba(100, 116, 139, 0.6)",
                                                        handleColor: "rgba(96, 165, 180, 0.9)",
                                                        handleActiveColor: "rgba(96, 165, 180, 1)",
                                                        dotActiveBorderColor: "rgba(96, 165, 180, 0.9)",
                                                    }
                                                }
                                            }}
                                        >
                                            <Slider
                                                min={1}
                                                max={20}
                                                step={1}
                                                value={gammaValue}
                                                onChange={(value) => setGammaValue(value)}
                                                style={{ margin: "0" }}
                                            />
                                        </ConfigProvider>
                                    </div>
                                </>
                            );
                        })()}
                    </div>

                    <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: "8px", marginBottom: "8px" }}>
                        <span style={{ fontSize: "12px" }}>Gene:</span>
                        <ConfigProvider
                            theme={{
                                components: {
                                    Select: {
                                        fontSize: 14,
                                        colorBgContainer: "rgba(55, 65, 81, 0.9)",
                                        colorBgElevated: "rgba(45, 55, 72, 0.98)",
                                        colorBorder: "rgba(100, 116, 139, 0.6)",
                                        colorText: "rgba(255, 255, 255, 0.85)",
                                        colorTextPlaceholder: "rgba(255, 255, 255, 0.45)",
                                        colorIcon: "rgba(255, 255, 255, 0.45)",
                                        optionSelectedBg: "rgba(100, 116, 139, 0.4)",
                                        optionActiveBg: "rgba(100, 116, 139, 0.25)",
                                        selectorBg: "rgba(55, 65, 81, 0.9)",
                                    }
                                }
                            }}
                        >
                            <Select
                                placeholder="Select a gene"
                                size="small"
                                value={selectedGene}
                                onChange={setSelectedGene}
                                loading={genesLoading}
                                suffixIcon={<DownOutlined style={{ color: "rgba(255, 255, 255, 0.45)" }} />}
                                style={{ width: "100%" }}
                                showSearch
                                allowClear
                                options={geneOptions}
                                optionRender={(option) => (
                                    <div>
                                        <div>{option.data.label}</div>
                                        <div style={{ fontSize: "12px", color: "rgba(255,255,255,0.5)" }}>
                                            {option.data.start.toLocaleString()} - {option.data.end.toLocaleString()}
                                        </div>
                                    </div>
                                )}
                                notFoundContent={genesLoading ? "Loading genes..." : "No genes found in this region"}
                            />
                        </ConfigProvider>
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                        <span style={{ fontSize: "12px" }}>Promoter:</span>
                        <ConfigProvider
                            theme={{
                                components: {
                                    Switch: {
                                        colorPrimary: "rgba(96, 165, 180, 0.95)",
                                        colorPrimaryHover: "rgba(110, 180, 195, 0.95)",
                                        handleBg: "rgba(255, 255, 255, 0.95)",
                                        colorTextQuaternary: "rgba(71, 85, 105, 0.9)",
                                        colorTextTertiary: "rgba(71, 85, 105, 0.7)",
                                        trackPadding: 2,
                                    }
                                }
                            }}
                        >
                            <Switch
                                checked={tssMode}
                                onChange={setTssMode}
                                disabled={!selectedGene}
                                size="small"
                                style={{ boxShadow: "none", outline: "none" }}
                            />
                        </ConfigProvider>
                    </div>

                    {/* ChromHMM State Selector */}
                    <div style={{ marginTop: "12px", paddingTop: "12px", borderTop: "1px solid #444" }}>
                        <style>{`
                            .chromhmm-select-wrap .ant-select-disabled,
                            .chromhmm-select-wrap .ant-select.ant-select-disabled,
                            .chromhmm-select-root.ant-select-disabled {
                                --ant-select-border-color: rgba(100, 116, 139, 0.35) !important;
                                --ant-select-background-color: rgba(50, 60, 80, 0.6) !important;
                                border-color: rgba(100, 116, 139, 0.35) !important;
                                background-color: rgba(50, 60, 80, 0.6) !important;
                                box-shadow: none !important;
                            }
                        `}</style>
                        <div className="chromhmm-select-wrap" style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: "8px", marginBottom: "8px" }}>
                            <span style={{ fontSize: "12px" }}>ChromHMM:</span>
                            <ConfigProvider
                                theme={{
                                    token: {
                                        colorBorderDisabled: "rgba(100, 116, 139, 0.35)",
                                        colorBgContainerDisabled: "rgba(50, 60, 80, 0.6)",
                                    },
                                    components: {
                                        Select: {
                                            fontSize: 14,
                                            colorBgContainer: "rgba(55, 65, 81, 0.9)",
                                            colorBgElevated: "rgba(45, 55, 72, 0.98)",
                                            colorBorder: "rgba(100, 116, 139, 0.6)",
                                            colorText: "rgba(255, 255, 255, 0.85)",
                                            colorTextPlaceholder: "rgba(255, 255, 255, 0.45)",
                                            colorIcon: "rgba(255, 255, 255, 0.45)",
                                            optionSelectedBg: "rgba(100, 116, 139, 0.4)",
                                            optionActiveBg: "rgba(100, 116, 139, 0.25)",
                                            selectorBg: "rgba(55, 65, 81, 0.9)",
                                            clearBg: "rgba(71, 85, 105, 0.8)",
                                        }
                                    }
                                }}
                            >
                                <Select
                                    placeholder={sessionId && !uploadChromHMMCsv ? "No file" : "Select a state"}
                                    size="small"
                                    value={selectedChromHMMState}
                                    onChange={setSelectedChromHMMState}
                                    disabled={!!(sessionId && !uploadChromHMMCsv)}
                                    suffixIcon={<DownOutlined style={{ color: "rgba(255, 255, 255, 0.45)" }} />}
                                    style={{ width: "100%" }}
                                    showSearch
                                    allowClear
                                    options={chromHMMOptions}
                                    notFoundContent="No states found"
                                    rootClassName="chromhmm-select-root"
                                />
                            </ConfigProvider>
                        </div>
                    </div>

                    {/* Enhancer Bins, Track Opacity, Filter Combinations - always visible for consistent panel layout */}
                    <div style={{ marginTop: "12px", paddingTop: "12px", borderTop: "1px solid #444" }}>
                        <Popover
                            title={<span style={{ color: "#fff", padding: "12px 16px 0px 16px", margin: 0, display: "block" }}>Select Enhancer Bins ({selectedEnhancerBins.length}/{filteredEnhancerBins.length})</span>}
                            content={
                                <div style={{ width: "200px", background: "rgba(30, 41, 59, 0.98)", padding: "8px 16px 12px 16px" }}>
                                    {allEnhancerBins.length > 0 ? (
                                        <>
                                            <div style={{
                                                maxHeight: "300px",
                                                overflowY: "auto",
                                                overflowX: "hidden",
                                                marginBottom: "5px",
                                            }} className="panel-scroll">
                                                <ConfigProvider
                                                    theme={{
                                                        components: {
                                                            Checkbox: {
                                                                colorPrimary: "rgba(100, 116, 139, 0.9)",
                                                                colorPrimaryHover: "rgba(148, 163, 184, 0.9)",
                                                                colorBgContainer: "rgba(55, 65, 81, 0.6)",
                                                                colorBorder: "rgba(100, 116, 139, 0.6)",
                                                            }
                                                        }
                                                    }}
                                                >
                                                    <Checkbox.Group
                                                        value={selectedEnhancerBins}
                                                        onChange={(checkedValues) => setSelectedEnhancerBins(checkedValues as number[])}
                                                        style={{ display: 'flex', flexDirection: 'column', gap: '3px', width: '100%' }}
                                                    >
                                                        {filteredEnhancerBins.map(({ bin, originalIndex }: { bin: EnhancerBin; originalIndex: number }) => {
                                                            const isCustomBin = customEnhancerBinKeys.has(`${bin.start}:${bin.end}`);
                                                            // The analysis measures the whole region, so that is what the list names;
                                                            // bin.start/end are only the representative bead where it is drawn.
                                                            const regionBeads = bin.beads?.length ? bin.beads : null;
                                                            const regionStart = regionBeads ? startValue + regionBeads[0] * effectiveResolution : bin.start;
                                                            const regionEnd = regionBeads ? startValue + (regionBeads[regionBeads.length - 1] + 1) * effectiveResolution : bin.end;
                                                            return (
                                                                <Checkbox key={originalIndex} value={originalIndex} style={{ alignItems: 'center', color: "rgba(255,255,255,0.85)", width: '100%' }}>
                                                                    <span
                                                                        title={regionBeads && regionBeads.length > 1 ? `Region of ${regionBeads.length} beads; drawn at ${bin.start.toLocaleString()} - ${bin.end.toLocaleString()}` : undefined}
                                                                        style={{ fontSize: "11px", lineHeight: '1', color: isCustomBin ? "#D8A865" : "rgba(255,255,255,0.85)", whiteSpace: 'nowrap' }}
                                                                    >
                                                                        {regionStart.toLocaleString()} - {regionEnd.toLocaleString()}
                                                                        {isCustomBin && <span style={{ marginLeft: '4px', fontSize: '9px', color: '#D8A865' }}></span>}
                                                                    </span>
                                                                </Checkbox>
                                                            );
                                                        })}
                                                    </Checkbox.Group>
                                                </ConfigProvider>
                                            </div>

                                            <div style={{ paddingTop: "10px", borderTop: "1px solid rgba(100, 116, 139, 0.5)" }}>
                                                <Button
                                                    size="small"
                                                    block
                                                    loading={enhancerAnalysisLoading}
                                                    disabled={selectedEnhancerBins.length < 2 || !selectedGene || !!(sessionId && !uploadDistanceMatrixBlob)}
                                                    onClick={handleEnhancerAnalysis}
                                                    style={{
                                                        background: selectedEnhancerBins.length < 2 || !selectedGene || !!(sessionId && !uploadDistanceMatrixBlob)
                                                            ? "rgba(55, 65, 81, 0.5)"
                                                            : "rgba(55, 65, 81, 0.9)",
                                                        borderColor: "rgba(100, 116, 139, 0.6)",
                                                        color: selectedEnhancerBins.length < 2 || !selectedGene || !!(sessionId && !uploadDistanceMatrixBlob)
                                                            ? "rgba(255, 255, 255, 0.35)"
                                                            : "rgba(255, 255, 255, 0.85)",
                                                    }}
                                                >
                                                    Analyze E-P
                                                </Button>
                                            </div>
                                        </>
                                    ) : (
                                        <div style={{ fontSize: "11px", color: "rgba(255,255,255,0.5)", padding: "8px 0" }}>
                                            {enhancerBinsLoading ? "Loading enhancer bins..." : "No enhancer bins in this region."}
                                        </div>
                                    )}
                                </div>
                            }
                            trigger="click"
                            // Same reason as the combinations popover: antd keeps the content
                            // mounted once opened, and this list renders one Checkbox per bin.
                            destroyOnHidden
                            open={enhancerBinsPopoverOpen}
                            onOpenChange={setEnhancerBinsPopoverOpen}
                            placement="left"
                            align={{ offset: [-18, 0] }}
                            styles={{ root: { background: "transparent" }, container: { padding: 0, background: "rgba(30, 41, 59, 0.98)", border: "1px solid rgba(100, 116, 139, 0.5)" } }}
                        >
                            <Button
                                size="small"
                                loading={enhancerBinsLoading}
                                disabled={!selectedGene || allEnhancerBins.length === 0 || !!(sessionId && !uploadDistanceMatrixBlob)}
                                icon={<FilterOutlined style={{ fontSize: '12px' }} />}
                                style={{
                                    width: "100%",
                                    background: !selectedGene || allEnhancerBins.length === 0 || !!(sessionId && !uploadDistanceMatrixBlob) ? "rgba(55, 65, 81, 0.5)" : "rgba(55, 65, 81, 0.9)",
                                    borderColor: "rgba(100, 116, 139, 0.6)",
                                    color: !selectedGene || allEnhancerBins.length === 0 || !!(sessionId && !uploadDistanceMatrixBlob) ? "rgba(255, 255, 255, 0.35)" : "rgba(255, 255, 255, 0.85)"
                                }}
                                title={sessionId && !uploadDistanceMatrixBlob ? "Upload distance matrix (NPZ) to enable Enhancer Bins" : undefined}
                            >
                                Enhancer Bins
                            </Button>
                        </Popover>

                        {/* Pipeline Opacity Slider */}
                            <div style={{ marginTop: "10px" }}>
                                <div style={{
                                    display: "flex",
                                    justifyContent: "space-between",
                                    alignItems: "center",
                                    marginBottom: "4px"
                                }}>
                                    <span style={{ fontSize: "11px", color: "rgba(255,255,255,0.7)" }}>
                                        Track Opacity
                                    </span>
                                    <span style={{ fontSize: "11px", color: "rgba(255,255,255,0.5)" }}>
                                        {Math.round(pipelineOpacity * 100)}%
                                    </span>
                                </div>
                                <ConfigProvider
                                    theme={{
                                        components: {
                                            Slider: {
                                                trackBg: "rgba(96, 165, 180, 0.6)",
                                                trackHoverBg: "rgba(96, 165, 180, 0.8)",
                                                railBg: "rgba(100, 116, 139, 0.4)",
                                                railHoverBg: "rgba(100, 116, 139, 0.6)",
                                                handleColor: "rgba(96, 165, 180, 0.9)",
                                                handleActiveColor: "rgba(96, 165, 180, 1)",
                                                dotActiveBorderColor: "rgba(96, 165, 180, 0.9)",
                                            }
                                        }
                                    }}
                                >
                                    <Slider
                                        min={0}
                                        max={1}
                                        step={0.05}
                                        value={pipelineOpacity}
                                        onChange={(value) => setPipelineOpacity(value)}
                                        style={{ margin: "0" }}
                                    />
                                </ConfigProvider>
                            </div>

                            {/* K Values Filter - Always shown, disabled until analysis completes */}
                            <div style={{ marginTop: "8px" }}>
                                <Popover
                                    content={
                                        <div style={{ width: "320px", background: "rgba(30, 41, 59, 0.98)", padding: "12px 16px" }}>
                                            {/* Show Analysis Results Switch */}
                                            <div style={{ marginBottom: "12px", paddingBottom: "12px", borderBottom: "1px solid rgba(100, 116, 139, 0.5)" }}>
                                                <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                                                    <ConfigProvider
                                                        theme={{
                                                            components: {
                                                                Switch: {
                                                                    colorPrimary: "rgba(96, 165, 180, 0.95)",
                                                                    colorPrimaryHover: "rgba(110, 180, 195, 0.95)",
                                                                    handleBg: "rgba(255, 255, 255, 0.95)",
                                                                    colorTextQuaternary: "rgba(71, 85, 105, 0.9)",
                                                                    colorTextTertiary: "rgba(71, 85, 105, 0.7)",
                                                                    trackPadding: 2,
                                                                }
                                                            }
                                                        }}
                                                    >
                                                        <Switch
                                                            size="small"
                                                            checked={showAnalysisResult}
                                                            onChange={setShowAnalysisResult}
                                                            disabled={!isPromoterAnalysisActive}
                                                            style={{ boxShadow: "none", outline: "none" }}
                                                        />
                                                    </ConfigProvider>
                                                    <span style={{ fontSize: "11px", color: "rgba(255,255,255,0.85)" }}>Show Results</span>
                                                </div>
                                            </div>

                                            {/* Combination Tree Selection. The reserved scrollbar gutter stops rows re-wrapping
                                                when the list crosses 300px mid-expand and a scrollbar appears. */}
                                            <div style={{ maxHeight: "300px", overflowY: "auto", overflowX: "hidden", scrollbarGutter: "stable" }} className="panel-scroll">
                                                <div style={{ position: "sticky", top: 0, zIndex: 1, marginBottom: "8px", paddingBottom: "8px", fontSize: "11px", fontWeight: "bold", color: "#fff", display: "flex", justifyContent: "space-between", alignItems: "center", background: "rgba(30, 41, 59, 0.98)" }}>
                                                    <span>Selected Samples ({selectedSubtypeKeys.size}/3)</span>
                                                    <ConfigProvider
                                                        theme={{
                                                            components: {
                                                                Button: {
                                                                    defaultBg: "rgba(55, 65, 81, 0.9)",
                                                                    defaultBorderColor: "rgba(100, 116, 139, 0.6)",
                                                                    defaultColor: "rgba(255, 255, 255, 0.85)",
                                                                    defaultHoverBg: "rgba(71, 85, 105, 0.95)",
                                                                    defaultHoverBorderColor: "rgba(148, 163, 184, 0.7)",
                                                                    defaultHoverColor: "rgba(255, 255, 255, 0.95)",
                                                                    defaultActiveBg: "rgba(51, 65, 85, 0.95)",
                                                                    defaultActiveBorderColor: "rgba(148, 163, 184, 0.7)",
                                                                    defaultActiveColor: "rgba(255, 255, 255, 0.95)",
                                                                }
                                                            }
                                                        }}
                                                    >
                                                        <Button
                                                            size="small"
                                                            onClick={handleShowSampleComparison}
                                                            disabled={selectedSubtypeKeys.size === 0}
                                                            style={{
                                                                fontSize: "10px",
                                                                padding: "0 6px",
                                                                height: "20px",
                                                                lineHeight: "18px",
                                                            }}
                                                        >
                                                            Show
                                                        </Button>
                                                    </ConfigProvider>
                                                </div>
                                                {availableKValues.length > 0 ? (
                                                    <ConfigProvider
                                                        theme={{
                                                            token: {
                                                                colorPrimary: "#64748b",
                                                            },
                                                            components: {
                                                                Tree: {
                                                                    colorBgContainer: "transparent",
                                                                    colorText: "rgba(255,255,255,0.85)",
                                                                    colorTextDescription: "rgba(255,255,255,0.65)",
                                                                    controlItemBgHover: "rgba(100, 116, 139, 0.3)",
                                                                    controlItemBgActive: "rgba(100, 116, 139, 0.5)",
                                                                    colorPrimary: "#64748b",
                                                                    colorPrimaryHover: "#94a3b8",
                                                                },
                                                                Checkbox: {
                                                                    colorPrimary: "#64748b",
                                                                    colorPrimaryHover: "#94a3b8",
                                                                    colorBgContainer: "rgba(55, 65, 81, 0.6)",
                                                                    colorBorder: "rgba(100, 116, 139, 0.6)",
                                                                }
                                                            }
                                                        }}
                                                    >
                                                        <Tree
                                                            className="subtype-tree-container"
                                                            checkable
                                                            selectable={false}
                                                            switcherIcon={<DownOutlined style={{ color: "rgba(255,255,255,0.65)" }} />}
                                                            checkedKeys={selectedCombinationKeys}
                                                            expandedKeys={[...expandedKKeys, ...expandedComboKeys]}
                                                            onExpand={(_expandedKeys, { node, expanded }) => {
                                                                const key = node.key as string;
                                                                if (key.startsWith('k-')) {
                                                                    if (expanded) {
                                                                        setExpandedKKeys(prev => prev.includes(key) ? prev : [...prev, key]);
                                                                    } else {
                                                                        setExpandedKKeys(prev => prev.filter(k => k !== key));
                                                                    }
                                                                }
                                                                if (key.startsWith('combo-') && expanded) {
                                                                    setExpandedComboKeys(prev => prev.includes(key) ? prev : [...prev, key]);
                                                                    const idx = parseInt(key.replace('combo-', ''));
                                                                    const combo = significantCombinations[idx];
                                                                    if (combo && combinationStructureData[key] === undefined && loadingCombinationKey !== key) {
                                                                        loadCombinationStructure(key, combo.bead_ids);
                                                                    }
                                                                }
                                                                if (key.startsWith('combo-') && !expanded) {
                                                                    setExpandedComboKeys(prev => prev.filter(k => k !== key));
                                                                }
                                                            }}
                                                            onCheck={(checkedKeys) => {
                                                                const nextKeys = Array.isArray(checkedKeys) ? checkedKeys : checkedKeys.checked;
                                                                setSelectedCombinationKeys(nextKeys as string[]);
                                                                const selectedKs = new Set<number>();
                                                                (nextKeys as string[]).forEach(key => {
                                                                    if (key.startsWith('combo-')) {
                                                                        const idx = parseInt(key.replace('combo-', ''));
                                                                        const combo = significantCombinations[idx];
                                                                        if (combo) selectedKs.add(combo.k);
                                                                    }
                                                                });
                                                                setSelectedKValues([...selectedKs].sort((a, b) => a - b));
                                                            }}
                                                            treeData={combinationTreeData}
                                                            // antd only virtualises the tree when it owns a height. Without one it
                                                            // renders every node as real DOM, and defaultExpandAll means every node
                                                            // is visible - so mounting, unmounting or re-rendering this popover cost
                                                            // hundreds of ms of pure JS. The wrapper above caps out at 300px, so a
                                                            // 260px list plus the sticky header keeps the panel the same size.
                                                            height={260}
                                                            defaultExpandAll
                                                            style={{ background: "transparent", width: "100%" }}
                                                        />
                                                    </ConfigProvider>
                                                ) : (
                                                    <div style={{ fontSize: "11px", color: "rgba(255,255,255,0.5)", padding: "8px" }}>
                                                        No combinations available.
                                                    </div>
                                                )}
                                            </div>
                                        </div>
                                    }
                                    trigger="click"
                                    // antd keeps popover content mounted once opened, so without
                                    // this the whole Tree stayed in the render path for the rest
                                    // of the session.
                                    destroyOnHidden
                                    open={kValuesPopoverOpen}
                                    onOpenChange={setKValuesPopoverOpen}
                                    // Pinned by its top edge instead of centred on the button ("left"). Centred, every
                                    // change in height (k groups expanding, frame by frame) had to be re-centred a frame
                                    // late, so the popover grew then snapped up: it shook. With the top fixed it just
                                    // grows downward. The top sits where the fully expanded popover used to be
                                    // centred, and the arrow at that same depth, so it still points at the button.
                                    // (A named placement, not raw align points: those leave the arrow unstyled.)
                                    placement="leftTop"
                                    align={{ offset: [-18, K_POPOVER_BUTTON_HALF_PX - K_POPOVER_ANCHOR_PX] }}
                                    styles={{
                                        root: { background: "transparent" },
                                        container: { padding: 0, background: "rgba(30, 41, 59, 0.98)", border: "1px solid rgba(100, 116, 139, 0.5)" },
                                        // top is the arrow box's edge: pull it up by half its 16px box to centre it.
                                        // (Not transform - antd rotates the arrow with it.)
                                        arrow: { top: K_POPOVER_ANCHOR_PX, marginTop: -8 },
                                    }}
                                >
                                    <Button
                                        size="small"
                                        icon={<UnorderedListOutlined style={{ fontSize: '12px' }} />}
                                        style={{
                                            width: "100%",
                                            background: (!showEnhancerAnalysis || !analysisData || !!(sessionId && !uploadDistanceMatrixBlob)) ? "rgba(55, 65, 81, 0.5)" : "rgba(55, 65, 81, 0.9)",
                                            borderColor: "rgba(100, 116, 139, 0.6)",
                                            color: (!showEnhancerAnalysis || !analysisData || !!(sessionId && !uploadDistanceMatrixBlob)) ? "rgba(255, 255, 255, 0.35)" : "rgba(255, 255, 255, 0.85)"
                                        }}
                                        disabled={!showEnhancerAnalysis || !analysisData || !!(sessionId && !uploadDistanceMatrixBlob)}
                                        title={sessionId && !uploadDistanceMatrixBlob ? "Upload distance matrix (NPZ) to enable Filter Combinations" : undefined}
                                    >
                                        Filter Combinations{significantCombinations.length > 0 ? ` (${selectedCombinationKeys.filter(k => k.startsWith('combo-')).length}/${significantCombinations.length})` : ''}
                                    </Button>
                                </Popover>
                            </div>
                        </div>
                    </div>
                    </div>
                    </div>
                    <button
                        type="button"
                        className="controls-collapse-toggle"
                        aria-label={controlsExpanded ? "Collapse controls" : "Expand controls"}
                        aria-expanded={controlsExpanded}
                        title={controlsExpanded ? "Collapse controls" : "Expand controls"}
                        onClick={toggleControls}
                    >
                        {/* Wide, flat chevron: antd's DownOutlined is too tall for this slim foot */}
                        <svg
                            width="18"
                            height="6"
                            viewBox="0 0 18 6"
                            fill="none"
                            aria-hidden="true"
                            style={{
                                transform: controlsExpanded ? "rotate(180deg)" : "none",
                                transition: "transform 0.3s ease",
                            }}
                        >
                            <polyline points="1,1 9,5 17,1" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
                        </svg>
                    </button>
                </div>

                {/* 2D Radar Plot - separate panel below operation controls */}
                {/* Use beads[selectedBeadIndex] so ENCODE track values appear after async load */}
                {/* {selectedBeadIndex != null && selectedBeadIndex < beads.length && (
                    <div
                        style={{
                            width: "100%",
                            boxSizing: "border-box",
                            background: "rgba(30, 41, 59, 0.95)",
                            border: "1px solid rgba(100, 116, 139, 0.5)",
                            padding: "10px",
                            borderRadius: "8px",
                            flexShrink: 0,
                            position: "relative",
                        }}
                    >
                        <span
                            style={{
                                position: "absolute",
                                top: "8px",
                                right: "8px",
                                cursor: "pointer",
                                color: "rgba(255,255,255,0.7)",
                                fontSize: "8px",
                            }}
                            onClick={() => setSelectedBeadIndex(null)}
                            onMouseEnter={(e) => { e.currentTarget.style.color = "#fff"; }}
                            onMouseLeave={(e) => { e.currentTarget.style.color = "rgba(255,255,255,0.7)"; }}
                        >
                            <CloseOutlined />
                        </span>
                        <RadarPlot2D
                            beadData={isFormulaMode && pipelineBeads ? pipelineBeads[selectedBeadIndex] : beads[selectedBeadIndex]}
                            trackNames={isFormulaMode ? ["Formula Score"] : allTrackNames}
                            enabledTrackIndices={pipelineEnabledTrackIndices}
                        />
                    </div>
                )} */}
                </div>

                {/* Legend + Hovered bead info */}
                <div
                    className={showCloseButton ? "control-panel-fade-in-left" : undefined}
                    style={{
                        position: "absolute",
                        top: "10px",
                        left: "10px",
                        display: "flex",
                        flexDirection: "column",
                        alignItems: "flex-start",
                        gap: "8px",
                    }}
                >
                    <div className={showInfoPanel ? "overlay-collapse" : "overlay-collapse overlay-collapse--hidden"}>
                    {/* Unpadded layer: the card's own padding and border could not collapse to 0 */}
                    <div>
                    <div
                        style={{
                            background: "rgba(30, 41, 59, 0.95)",
                            border: "1px solid rgba(100, 116, 139, 0.5)",
                            color: "#fff",
                            padding: "15px",
                            borderRadius: "8px",
                            fontSize: "12px",
                            maxWidth: "220px",
                            textAlign: "left",
                        }}
                    >
                        <div style={{ marginBottom: "10px", fontSize: "11px", color: "rgba(255, 255, 255, 0.9)", lineHeight: 1.5, textAlign: "left" }}>
                            <div><strong>Cell Line:</strong> {cellLine}</div>
                            <div><strong>ChrID:</strong> {chrId}</div>
                            <div><strong>Region:</strong> {startValue.toLocaleString()} – {endValue.toLocaleString()}</div>
                            <div><strong>Sample ID:</strong> {sampleId}</div>
                        </div>
                        <div style={{ borderTop: "1px solid rgba(100, 116, 139, 0.4)", paddingTop: "10px", marginBottom: "10px", fontWeight: "bold", textAlign: "left" }}>Bead Colors:</div>
                        <div style={{ display: "flex", alignItems: "center", marginBottom: "4px" }}>
                            <div style={{ width: "12px", height: "12px", backgroundColor: "#D8A865", marginRight: "6px", borderRadius: "2px" }} />
                            Hovered / Selected Bead
                        </div>
                        <div style={{ display: "flex", alignItems: "center", marginBottom: "4px" }}>
                            <div style={{ width: "12px", height: "12px", backgroundColor: "#ff4d6d", marginRight: "6px", borderRadius: "2px" }} />
                            Gene / Promoter
                        </div>
                        <div style={{ display: "flex", alignItems: "center", marginBottom: "4px" }}>
                            <div style={{ width: "12px", height: "12px", backgroundColor: "#0077b6", marginRight: "6px", borderRadius: "2px" }} />
                            ChromHMM Beads
                        </div>
                    </div>
                    </div>
                    </div>
                    {/* Hovered bead info - below Legend */}
                    {hoveredBead?.viewKey === panelViewKey && hoveredBead.beadIndex >= 0 && hoveredBead.beadIndex < beads.length && (
                        <div
                            style={{
                                background: "rgba(30, 41, 59, 0.95)",
                                border: "1px solid rgba(100, 116, 139, 0.5)",
                                color: "#fff",
                                padding: "10px 15px",
                                borderRadius: "8px",
                                fontSize: "11px",
                                maxWidth: "220px",
                                textAlign: "left",
                                lineHeight: 1.5,
                            }}
                        >
                            <div style={{ fontWeight: "bold", marginBottom: "4px" }}>Hovered Bead:</div>
                            <div><strong>Index:</strong> {hoveredBead.beadIndex}</div>
                            <div><strong>Range:</strong> {(startValue + hoveredBead.beadIndex * effectiveResolution).toLocaleString()} – {(Math.min(startValue + (hoveredBead.beadIndex + 1) * effectiveResolution, endValue)).toLocaleString()}</div>
                        </div>
                    )}
                </div>
            </div>

            {/* Track Table Modal */}
            <ConfigProvider
                theme={{
                    components: {
                        Modal: {
                            contentBg: "rgba(30, 41, 59, 0.98)",
                            headerBg: "rgba(30, 41, 59, 0.98)",
                            titleColor: "rgba(255, 255, 255, 0.9)",
                            colorText: "rgba(255, 255, 255, 0.85)",
                            colorIcon: "rgba(255, 255, 255, 0.6)",
                            colorIconHover: "rgba(255, 255, 255, 0.9)",
                        },
                        Table: {
                            colorBgContainer: "rgba(30, 41, 59, 0.98)",
                            colorBorderSecondary: "rgba(100, 116, 139, 0.5)",
                            colorText: "rgba(255, 255, 255, 0.85)",
                            headerBg: "rgba(45, 55, 72, 0.98)",
                            headerColor: "rgba(255, 255, 255, 0.9)",
                            rowHoverBg: "rgba(100, 116, 139, 0.15)",
                            rowSelectedBg: "rgba(100, 116, 139, 0.25)",
                            rowSelectedHoverBg: "rgba(100, 116, 139, 0.35)",
                            // Header search/sort icons derive from these; antd's light defaults were near-black here
                            colorIcon: "rgba(255, 255, 255, 0.75)",
                            colorIconHover: "rgba(255, 255, 255, 1)",
                            // Active sort arrow / applied filter
                            colorPrimary: "#00d9ff",
                        },
                        Button: {
                            defaultBg: "rgba(55, 65, 81, 0.9)",
                            defaultBorderColor: "rgba(100, 116, 139, 0.6)",
                            defaultColor: "rgba(255, 255, 255, 0.85)",
                            defaultHoverBg: "rgba(71, 85, 105, 0.95)",
                            defaultHoverBorderColor: "rgba(148, 163, 184, 0.7)",
                            defaultHoverColor: "rgba(255, 255, 255, 0.95)",
                            defaultActiveBg: "rgba(51, 65, 85, 0.95)",
                            defaultActiveBorderColor: "rgba(148, 163, 184, 0.7)",
                            defaultActiveColor: "rgba(255, 255, 255, 0.95)",
                            primaryColor: "rgba(255, 255, 255, 0.95)",
                            colorPrimary: "rgba(100, 116, 139, 0.9)",
                            colorPrimaryHover: "rgba(148, 163, 184, 0.95)",
                            colorPrimaryActive: "rgba(71, 85, 105, 0.95)",
                        },
                        Spin: {
                            colorPrimary: "#00d9ff",
                        },
                        Pagination: {
                            colorPrimary: "#00d9ff",
                            colorBgContainer: "rgba(55, 65, 81, 0.9)",
                            colorBorder: "rgba(100, 116, 139, 0.6)",
                            colorText: "rgba(255, 255, 255, 0.85)",
                            colorTextDisabled: "rgba(255, 255, 255, 0.35)",
                        },
                        Checkbox: {
                            colorPrimary: "rgba(100, 116, 139, 0.9)",
                            colorBgContainer: "rgba(55, 65, 81, 0.6)",
                            colorBorder: "rgba(100, 116, 139, 0.6)",
                            colorWhite: "#fff",
                            // Locked rows (tracks already imported): light tick on a slate box, not black
                            colorTextDisabled: "rgba(255, 255, 255, 0.7)",
                            colorBgContainerDisabled: "rgba(100, 116, 139, 0.45)",
                        },
                    }
                }}
            >
                <Modal
                    rootClassName="encode-track-modal"
                    title="Select ENCODE Tracks"
                    width="80vw"
                    open={trackTableModalVisible}
                    onCancel={closeTrackTableModal}
                    styles={{
                        mask: { backgroundColor: "rgba(0, 0, 0, 0.65)" },
                        container: { border: "1px solid rgba(100, 116, 139, 0.5)", borderRadius: "8px", backgroundColor: "rgba(30, 41, 59, 0.98)" },
                        header: { backgroundColor: "rgba(30, 41, 59, 0.98)", color: "rgba(255, 255, 255, 0.9)" },
                        body: { borderBottom: "1px solid rgba(100, 116, 139, 0.3)", backgroundColor: "rgba(30, 41, 59, 0.98)" },
                        footer: { backgroundColor: "rgba(30, 41, 59, 0.98)" },
                    }}
                    footer={[
                        <Button key="back" onClick={closeTrackTableModal}>
                            Cancel
                        </Button>,
                        <Button
                            key="submit"
                            type="primary"
                            onClick={confirmTrackSelection}
                            disabled={selectedTrackData.length === 0}
                        >
                            OK ({selectedTrackData.length} selected)
                        </Button>
                    ]}
                >
                    {trackDataSource.length === 0 ? (
                        <div style={{ textAlign: 'center', padding: '40px' }}>
                            <Spin size="large" />
                            <div style={{ marginTop: '20px', color: 'rgba(255, 255, 255, 0.6)' }}>Loading track data...</div>
                        </div>
                    ) : (
                        <Table
                            key={tableKey}
                            bordered
                            dataSource={trackDataSource}
                            rowKey="Accession"
                            columns={trackTableColumns}
                            rowSelection={rowSelection}
                            pagination={{
                                pageSize: 10,
                                showSizeChanger: false,
                                showTotal: (total) => `Total ${total} tracks`,
                            }}
                            scroll={{
                                x: "max-content",
                                y: "60vh",
                            }}
                            size="small"
                        />
                    )}
                </Modal>
            </ConfigProvider>
        </div>
    );
}

// Wrapper: header + split layout + one or two ChromosomeViewerPanels
/** Idle time before a panel scrollbar fades out. */
const SCROLLBAR_IDLE_FADE_MS = 1000;

/**
 * Fades the panel scrollbars out once their list stops scrolling.
 *
 * CSS has no ":scrolling" state, so the visible state is a class. One delegated listener covers
 * every .panel-scroll on the page, present or future - scroll events do not bubble, hence the
 * capture phase. antd's own virtual lists are not handled here: rc-virtual-list already hides its
 * scrollbar three seconds after scrolling stops.
 */
function useFadingScrollbars() {
    useEffect(() => {
        const timers = new Map<HTMLElement, number>();

        const clear = (el: HTMLElement) => {
            const pending = timers.get(el);
            if (pending !== undefined) window.clearTimeout(pending);
        };

        const onScroll = (event: Event) => {
            const el = event.target;
            if (!(el instanceof HTMLElement) || !el.classList.contains("panel-scroll")) return;
            clear(el);
            el.classList.add("is-scrolling");
            timers.set(el, window.setTimeout(() => {
                el.classList.remove("is-scrolling");
                timers.delete(el);
            }, SCROLLBAR_IDLE_FADE_MS));
        };

        document.addEventListener("scroll", onScroll, true);
        return () => {
            document.removeEventListener("scroll", onScroll, true);
            timers.forEach((id, el) => {
                window.clearTimeout(id);
                el.classList.remove("is-scrolling");
            });
            timers.clear();
        };
    }, []);
}

/** Icon-only header switch; lit like the Data button while its overlay is shown. */
function HeaderToggleButton({ icon, active, label, onClick }: {
    icon: React.ReactNode;
    active: boolean;
    label: string;
    onClick: () => void;
}) {
    return (
        <Tooltip title={label} placement="bottom">
            <Button
                size="middle"
                icon={icon}
                aria-label={label}
                aria-pressed={active}
                onClick={onClick}
                style={{
                    background: active ? "rgba(0, 217, 255, 0.15)" : "transparent",
                    color: active ? "#00d9ff" : "rgba(255, 255, 255, 0.55)",
                    border: `1px solid ${active ? "rgba(0, 217, 255, 0.4)" : "rgba(100, 116, 139, 0.6)"}`,
                    borderRadius: "6px",
                    transition: "background 0.3s ease, color 0.3s ease, border-color 0.3s ease",
                }}
            />
        </Tooltip>
    );
}

export default function ChromosomeViewer3D({
    sessionId,
    resolution,
    cellLine = "Calu3",
    chrId = "chr8",
    startValue = 127200000,
    endValue = 127750000,
    sampleId = 0,
    trackNames = ["DNase", "H3K4me1", "H3K4me3", "H3K27ac", "H3K27me3", "RNASeq"],
    normalize = true,
}: ChromosomeViewerProps) {
    useFadingScrollbars();
    const navigate = useNavigate();
    const [uploadModalOpen, setUploadModalOpen] = useState(false);
    // Free the GB-sized bigWigs earlier versions cached in this browser (see clearCachedTrackFiles)
    useEffect(() => {
        clearCachedTrackFiles().catch(() => { /* storage unavailable: nothing to free */ });
    }, []);
    const [showInfoPanel, setShowInfoPanel] = useState(true);
    const [showHeatmap, setShowHeatmap] = useState(true);
    const [uploadedSessions, setUploadedSessions] = useState<Array<{
        sessionId: string;
        cellLine: string;
        chrId: string;
        startValue: number;
        endValue: number;
        sampleId: number;
        timestamp: number;
    }>>([]);
    const [comparisonParams, setComparisonParams] = useState<{
        cellLine: string; chrId: string; startValue: number; endValue: number; sampleId: number;
        sessionId?: string;
    } | null>(null);
    const [mainGamma, setMainGamma] = useState<number>(5);
    const [comparisonGamma, setComparisonGamma] = useState<number>(5);
    const [isClosing, setIsClosing] = useState(false);
    const [rightPanelReady, setRightPanelReady] = useState(false);
    const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const openDelayTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const [isLayoutTransitioning, setIsLayoutTransitioning] = useState(false);
    const transitionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    const handleCloseComparison = useCallback(() => {
        if (closeTimerRef.current) return;
        setIsClosing(true);
        setIsLayoutTransitioning(true);
        setRightPanelReady(false);
        closeTimerRef.current = setTimeout(() => {
            closeTimerRef.current = null;
            setComparisonParams(null);
            setIsClosing(false);
            setIsLayoutTransitioning(false);
        }, 620);
    }, []);

    useEffect(() => () => {
        if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
        if (openDelayTimerRef.current) clearTimeout(openDelayTimerRef.current);
        if (transitionTimerRef.current) clearTimeout(transitionTimerRef.current);
    }, []);

    // Defer mounting right panel until layout animation completes - avoids jank during open
    useEffect(() => {
        if (!comparisonParams) {
            setRightPanelReady(false);
            if (openDelayTimerRef.current) {
                clearTimeout(openDelayTimerRef.current);
                openDelayTimerRef.current = null;
            }
            return;
        }
        if (isClosing) return;
        openDelayTimerRef.current = setTimeout(() => {
            openDelayTimerRef.current = null;
            setRightPanelReady(true);
        }, 620);
        return () => {
            if (openDelayTimerRef.current) clearTimeout(openDelayTimerRef.current);
        };
    }, [comparisonParams, isClosing]);

    const comparisonExpanded = Boolean(comparisonParams && !isClosing);

    // Dim main panel during layout transition to mask Three.js viewport resize jump
    useEffect(() => {
        if (!comparisonParams && !isClosing) return;
        setIsLayoutTransitioning(true);
        if (transitionTimerRef.current) clearTimeout(transitionTimerRef.current);
        transitionTimerRef.current = setTimeout(() => {
            transitionTimerRef.current = null;
            setIsLayoutTransitioning(false);
        }, 640);
        return () => {
            if (transitionTimerRef.current) clearTimeout(transitionTimerRef.current);
        };
    }, [comparisonParams, isClosing]);

    useEffect(() => {
        getAllUploadSessions().then((sessions) => {
            setUploadedSessions(
                sessions.map((s) => ({
                    sessionId: s.sessionId,
                    cellLine: s.cellLine,
                    chrId: s.chrId,
                    startValue: s.startValue,
                    endValue: s.endValue,
                    sampleId: s.selectedSampleId ?? s.sampleIds[0] ?? 0,
                    timestamp: s.timestamp,
                }))
            );
        }).catch(() => setUploadedSessions([]));
    }, [uploadModalOpen]);

    const handleExampleDataClick = useCallback(async (option: string) => {
        const params = parseExampleDataOption(option);
        if (!params) return;
        const isSameAsCurrent =
            params.cellLine === cellLine &&
            params.chrId === chrId &&
            params.startValue === startValue &&
            params.endValue === endValue &&
            params.sampleId === sampleId;
        if (isSameAsCurrent) return;
        setComparisonParams(params);
    }, [cellLine, chrId, startValue, endValue, sampleId]);

    const isOptionDisplayed = useCallback((option: string) => {
        const params = parseExampleDataOption(option);
        if (!params) return false;
        const matchesMain =
            !sessionId &&
            params.cellLine === cellLine &&
            params.chrId === chrId &&
            params.startValue === startValue &&
            params.endValue === endValue &&
            params.sampleId === sampleId;
        if (matchesMain) return true;
        if (comparisonParams && !comparisonParams.sessionId) {
            const matchesComparison =
                params.cellLine === comparisonParams.cellLine &&
                params.chrId === comparisonParams.chrId &&
                params.startValue === comparisonParams.startValue &&
                params.endValue === comparisonParams.endValue &&
                params.sampleId === comparisonParams.sampleId;
            if (matchesComparison) return true;
        }
        return false;
    }, [sessionId, cellLine, chrId, startValue, endValue, sampleId, comparisonParams]);

    const handleUploadedSessionClick = useCallback(
        (s: { sessionId: string; cellLine: string; chrId: string; startValue: number; endValue: number; sampleId: number }) => {
            const isSameAsMain =
                sessionId === s.sessionId &&
                cellLine === s.cellLine &&
                chrId === s.chrId &&
                startValue === s.startValue &&
                endValue === s.endValue &&
                sampleId === s.sampleId;
            if (isSameAsMain) return;
            const isSameAsComparison =
                comparisonParams?.sessionId === s.sessionId &&
                comparisonParams.cellLine === s.cellLine &&
                comparisonParams.chrId === s.chrId &&
                comparisonParams.startValue === s.startValue &&
                comparisonParams.endValue === s.endValue &&
                comparisonParams.sampleId === s.sampleId;
            if (isSameAsComparison) return;
            setComparisonParams({
                cellLine: s.cellLine,
                chrId: s.chrId,
                startValue: s.startValue,
                endValue: s.endValue,
                sampleId: s.sampleId,
                sessionId: s.sessionId,
            });
        },
        [sessionId, cellLine, chrId, startValue, endValue, sampleId, comparisonParams]
    );

    const isUploadedSessionDisplayed = useCallback(
        (s: { sessionId: string }) =>
            sessionId === s.sessionId || comparisonParams?.sessionId === s.sessionId,
        [sessionId, comparisonParams]
    );

    const handleDeleteUploadedSession = useCallback(
        async (e: React.MouseEvent, s: { sessionId: string }) => {
            e.stopPropagation();
            try {
                await deleteUploadSession(s.sessionId);
                setUploadedSessions((prev) => prev.filter((x) => x.sessionId !== s.sessionId));
                if (comparisonParams?.sessionId === s.sessionId) {
                    setComparisonParams(null);
                }
                if (sessionId === s.sessionId) {
                    navigate("/");
                }
                message.success("Data deleted");
            } catch (err) {
                message.error(`Failed to delete: ${err instanceof Error ? err.message : "Unknown error"}`);
            }
        },
        [comparisonParams, sessionId, navigate]
    );

    const exampleDropdownItems: MenuProps["items"] = useMemo(() => {
        const exampleItems: NonNullable<MenuProps["items"]> = Object.keys(EXAMPLE_DATA_OPTIONS).map((option, index) => {
            const disabled = isOptionDisplayed(option);
            return {
                key: `example-${index}`,
                label: (
                    <span style={{
                        padding: "4px 8px",
                        display: "block",
                        color: disabled ? "rgba(255, 255, 255, 0.4)" : "rgba(255, 255, 255, 0.85)",
                    }}>
                        {option}
                    </span>
                ),
                disabled,
                onClick: () => handleExampleDataClick(option),
            };
        });
        const uploadItems: NonNullable<MenuProps["items"]> = uploadedSessions.map((s) => {
            const label = `${s.cellLine}-${s.chrId}-${s.startValue}-${s.endValue}`;
            const disabled = isUploadedSessionDisplayed(s);
            return {
                key: `upload-${s.sessionId}`,
                label: (
                    <span
                        style={{
                            padding: "4px 8px",
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: "8px",
                            color: disabled ? "rgba(255, 255, 255, 0.4)" : "rgba(255, 255, 255, 0.85)",
                        }}
                    >
                        <span style={{ flex: 1, minWidth: 0 }}>{label} (Uploaded)</span>
                        <DeleteOutlined
                            style={{ fontSize: "12px", color: "rgba(255, 100, 100, 0.85)", flexShrink: 0 }}
                            onClick={(e) => handleDeleteUploadedSession(e, s)}
                            title="Delete"
                        />
                    </span>
                ),
                disabled,
                onClick: () => handleUploadedSessionClick(s),
            };
        });
        if (uploadItems.length > 0) {
            return [
                ...exampleItems,
                {
                    key: "upload-divider",
                    disabled: true,
                    label: (
                        <div
                            style={{
                                height: 1,
                                background: "rgba(148, 163, 184, 0.6)",
                                margin: "4px 0",
                                pointerEvents: "none",
                            }}
                        />
                    ),
                    style: { padding: "0 8px", minHeight: 9, cursor: "default" },
                },
                ...uploadItems,
            ];
        }
        return exampleItems;
    }, [handleExampleDataClick, isOptionDisplayed, handleUploadedSessionClick, isUploadedSessionDisplayed, handleDeleteUploadedSession, uploadedSessions]);

    return (
        <div style={{ width: "100%", height: "100vh", display: "flex", flexDirection: "column", overflow: "hidden" }}>
            <header
                style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    padding: "12px 10px 12px 15px",
                    borderBottom: "1px solid rgba(100, 116, 139, 0.3)",
                    background: "rgba(15, 23, 42, 0.95)",
                    flexShrink: 0,
                }}
            >
                <span
                    role="button"
                    tabIndex={0}
                    onClick={() => navigate("/")}
                    onKeyDown={(e) => e.key === "Enter" && navigate("/")}
                    style={{
                        display: "flex",
                        alignItems: "center",
                        gap: "6px",
                        fontSize: "20px",
                        fontWeight: 600,
                        color: "#fff",
                        letterSpacing: "-0.5px",
                        cursor: "pointer",
                        userSelect: "none",
                    }}
                >
                    <img
                        src="/Images/Sail_without_text_background_cropped.png"
                        alt="Sail logo"
                        style={{
                            width: "20px",
                            height: "20px",
                            objectFit: "contain",
                        }}
                    />
                    Sail
                </span>
                <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                    <HeaderToggleButton
                        icon={<ProfileOutlined />}
                        active={showInfoPanel}
                        label={"Toggle info panel"}
                        onClick={() => setShowInfoPanel((v) => !v)}
                    />
                    <HeaderToggleButton
                        icon={<HeatMapOutlined />}
                        active={showHeatmap}
                        label={"Toggle distance heatmaps"}
                        onClick={() => setShowHeatmap((v) => !v)}
                    />
                    <Button
                        size="middle"
                        icon={<UploadOutlined />}
                        onClick={() => setUploadModalOpen(true)}
                        style={{
                            fontSize: "13px",
                            fontWeight: 500,
                            background: "transparent",
                            color: "rgba(255, 255, 255, 0.85)",
                            border: "1px solid rgba(100, 116, 139, 0.6)",
                            borderRadius: "6px",
                            display: "flex",
                            alignItems: "center",
                            gap: "6px",
                        }}
                    >
                        Upload
                    </Button>
                    <Dropdown
                        menu={{
                            items: exampleDropdownItems,
                            style: {
                                width: "360px",
                                minWidth: "360px",
                                maxWidth: "360px",
                                padding: 0,
                                background: "rgba(30, 41, 59, 0.98)",
                                border: "1px solid rgba(100, 116, 139, 0.5)",
                                borderRadius: "8px",
                            },
                        }}
                        trigger={["hover"]}
                        placement="bottomRight"
                        styles={{ root: { width: "360px", padding: 0 } }}
                    >
                        <Button
                            size="middle"
                            icon={<DatabaseOutlined />}
                            style={{
                                fontSize: "13px",
                                fontWeight: 500,
                                background: "rgba(0, 217, 255, 0.15)",
                                color: "#00d9ff",
                                border: "1px solid rgba(0, 217, 255, 0.4)",
                                borderRadius: "6px",
                                display: "flex",
                                alignItems: "center",
                                gap: "6px",
                            }}
                        >
                            Data
                        </Button>
                    </Dropdown>
                </div>
            </header>

            <UploadModal open={uploadModalOpen} onClose={() => setUploadModalOpen(false)} />

            <div
                style={{
                    flex: 1,
                    display: "flex",
                    flexDirection: "row",
                    minHeight: 0,
                    overflow: "hidden",
                    contain: "layout",
                }}
            >
                {/* Main panel - shrinks to 50% when right panel is open. Dim during transition to mask Canvas resize jump. */}
                <div
                    style={{
                        flex: 1,
                        position: "relative",
                        minWidth: 0,
                        minHeight: 0,
                        flexBasis: comparisonExpanded ? "50%" : "100%",
                        transition: "flex-basis 0.6s cubic-bezier(0.25, 0.46, 0.45, 0.94), opacity 0.25s ease",
                        transform: "translateZ(0)",
                        contain: "layout",
                        opacity: isLayoutTransitioning ? 0.82 : 1,
                    }}
                >
                    <ChromosomeViewerPanel
                        sessionId={sessionId}
                        resolution={resolution}
                        cellLine={cellLine}
                        chrId={chrId}
                        startValue={startValue}
                        endValue={endValue}
                        sampleId={sampleId}
                        trackNames={trackNames ?? []}
                        normalize={normalize}
                        viewKey="main"
                        gammaValue={mainGamma}
                        onGammaChange={setMainGamma}
                        showInfoPanel={showInfoPanel}
                        showHeatmap={showHeatmap}
                    />
                </div>
                {/* Right panel - side by side, no overlay */}
                <div
                    style={{
                        flex: 1,
                        flexBasis: comparisonExpanded ? "50%" : "0%",
                        minWidth: 0,
                        position: "relative",
                        borderLeft: comparisonExpanded ? "1px solid rgba(100, 116, 139, 0.4)" : "none",
                        overflow: "hidden",
                        background: "#0a1929",
                        transition: "flex-basis 0.6s cubic-bezier(0.25, 0.46, 0.45, 0.94), border-color 0.4s ease",
                        display: "flex",
                        transform: "translateZ(0)",
                        contain: "layout",
                    }}
                >
                    {comparisonParams && rightPanelReady && (
                        <div style={{ flex: 1, minWidth: 0 }}>
                            <ChromosomeViewerPanel
                                sessionId={comparisonParams.sessionId}
                                resolution={5000}
                                cellLine={comparisonParams.cellLine}
                                chrId={comparisonParams.chrId}
                                startValue={comparisonParams.startValue}
                                endValue={comparisonParams.endValue}
                                sampleId={comparisonParams.sampleId}
                                trackNames={trackNames ?? []}
                                normalize={normalize}
                                viewKey="comparison"
                                showCloseButton
                                onClose={handleCloseComparison}
                                gammaValue={comparisonGamma}
                                onGammaChange={setComparisonGamma}
                                showInfoPanel={showInfoPanel}
                                showHeatmap={showHeatmap}
                            />
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
}
