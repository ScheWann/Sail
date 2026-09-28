/**
 * Default camera placement for a 3D chromatin structure.
 *
 * Looks along the structure's thinnest principal axis (the direction that folds the fewest beads
 * onto each other on screen), lays the longest axis horizontally and pulls the camera back until
 * every bead fits the viewport. On the example structures this cut on-screen bead overlap by
 * about a third against the fixed front view, landing close to the best of a brute-force sphere
 * search, for the cost of one 3x3 eigen-decomposition.
 */

export type Vec3 = [number, number, number];

export interface BestView {
    position: Vec3;
    target: Vec3;
    up: Vec3;
}

export interface BestViewOptions {
    /** Vertical field of view of the perspective camera, in degrees. */
    fovDeg: number;
    /** Viewport width / height. */
    aspect: number;
    /** Extra room around every bead centre, in scene units (bead radius, track ribbons...). */
    margin: number;
    /** Share of the viewport left empty around the structure. */
    padding?: number;
}

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
];
const negate = (a: Vec3): Vec3 => [-a[0], -a[1], -a[2]];

/** Eigenvectors of a symmetric 3x3 matrix by cyclic Jacobi rotations, sorted by eigenvalue, largest first. */
function principalAxes(m: number[][]): Vec3[] {
    const a = m.map((row) => [...row]);
    const v = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
    for (let sweep = 0; sweep < 50; sweep++) {
        const off = a[0][1] ** 2 + a[0][2] ** 2 + a[1][2] ** 2;
        if (off < 1e-18 * (a[0][0] ** 2 + a[1][1] ** 2 + a[2][2] ** 2 + 1e-300)) break;
        for (const [p, q] of [[0, 1], [0, 2], [1, 2]]) {
            if (Math.abs(a[p][q]) < 1e-300) continue;
            const theta = (a[q][q] - a[p][p]) / (2 * a[p][q]);
            const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
            const c = 1 / Math.sqrt(t * t + 1);
            const s = t * c;
            for (let k = 0; k < 3; k++) {
                const akp = a[k][p], akq = a[k][q];
                a[k][p] = c * akp - s * akq;
                a[k][q] = s * akp + c * akq;
            }
            for (let k = 0; k < 3; k++) {
                const apk = a[p][k], aqk = a[q][k];
                a[p][k] = c * apk - s * aqk;
                a[q][k] = s * apk + c * aqk;
            }
            for (let k = 0; k < 3; k++) {
                const vkp = v[k][p], vkq = v[k][q];
                v[k][p] = c * vkp - s * vkq;
                v[k][q] = s * vkp + c * vkq;
            }
        }
    }
    return [0, 1, 2]
        .sort((i, j) => a[j][j] - a[i][i])
        .map((i) => [v[0][i], v[1][i], v[2][i]] as Vec3);
}

export function computeBestView(points: Vec3[], { fovDeg, aspect, margin, padding = 0.06 }: BestViewOptions): BestView | null {
    const n = points.length;
    if (n === 0 || !(aspect > 0)) return null;

    const centroid: Vec3 = [0, 0, 0];
    for (const p of points) {
        centroid[0] += p[0] / n;
        centroid[1] += p[1] / n;
        centroid[2] += p[2] / n;
    }
    const rel = points.map((p): Vec3 => [p[0] - centroid[0], p[1] - centroid[1], p[2] - centroid[2]]);

    const cov = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
    for (const d of rel) {
        for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) cov[i][j] += d[i] * d[j];
    }
    let [right, up] = principalAxes(cov);

    // Eigenvector signs are arbitrary; pin them so the same structure always opens the same way:
    // the chain starts on the left, and the heavier tail along the vertical axis points up.
    if (dot(rel[0], right) > dot(rel[n - 1], right)) right = negate(right);
    if (rel.reduce((s, d) => s + dot(d, up) ** 3, 0) < 0) up = negate(up);
    const back = cross(right, up); // camera looks along -back

    // Coordinates in the view frame, recentred on the screen-space bounding box.
    const local = rel.map((d): Vec3 => [dot(d, right), dot(d, up), dot(d, back)]);
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const [x, y] of local) {
        minX = Math.min(minX, x); maxX = Math.max(maxX, x);
        minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    }
    const midX = (minX + maxX) / 2;
    const midY = (minY + maxY) / 2;

    // Smallest distance at which every bead (with its margin) stays inside the frustum. Beads
    // nearer the camera look bigger, so each is checked at its own depth.
    const tanV = Math.tan((fovDeg * Math.PI) / 360) * (1 - padding);
    const tanH = tanV * aspect;
    let distance = 0;
    for (const [x, y, z] of local) {
        distance = Math.max(
            distance,
            z + margin + (Math.abs(x - midX) + margin) / tanH,
            z + margin + (Math.abs(y - midY) + margin) / tanV,
        );
    }

    const target: Vec3 = [
        centroid[0] + right[0] * midX + up[0] * midY,
        centroid[1] + right[1] * midX + up[1] * midY,
        centroid[2] + right[2] * midX + up[2] * midY,
    ];
    return {
        target,
        position: [target[0] + back[0] * distance, target[1] + back[1] * distance, target[2] + back[2] * distance],
        up,
    };
}
