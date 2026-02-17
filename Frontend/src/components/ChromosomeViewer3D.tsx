import { useEffect, useState } from "react";
import { Canvas } from "@react-three/fiber";
import { OrbitControls } from "@react-three/drei";
import * as THREE from "three";
import { Select, Switch, Button, Popover, Checkbox, message } from "antd";
import { UnorderedListOutlined } from "@ant-design/icons";
import apiClient, {
    type SampleData,
    type TracksBinnedDataResponse,
    type Gene,
    type EnhancerBin,
    type EnhancerPromoterAnalysisResponse,
    type SignificantCombination,
    type BeadEnrichmentData,
} from "../api/client";

interface ChromosomeViewerProps {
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

// Color palette for different track regions
const TRACK_COLORS = [
    "#ff6b6b", // Red
    "#4ecdc4", // Cyan
    "#45b7d1", // Blue
    "#f9ca24", // Yellow
    "#6c5ce7", // Purple
    "#00d2d3", // Teal
    "#ff9ff3", // Pink
    "#54a0ff", // Light Blue
];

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

        // Extract track values for this sample/bin
        const trackValues = trackNames.map((trackName) => {
            const trackData = tracksResponse.tracks[trackName];
            if (trackData && trackData.data && binIndex < trackData.data.length) {
                return trackData.data[binIndex];
            }
            return 0;
        });

        return {
            position: [sample.x, sample.y, sample.z],
            trackValues,
            sampleData: sample,
        };
    });
}

// Component to create connected pipeline from all beads
function ChromosomePipeline({ beads }: { beads: BeadData[] }) {
    const numTracks = beads[0]?.trackValues.length || 5;
    const beadRadius = 0.8;
    const maxRadarRadius = 20;
    const scale = 1;

    if (beads.length < 2) return null;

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
            ).normalize();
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
            ).normalize();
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
            ).normalize();
        }

        // Use a global reference direction to ensure consistency
        const globalUp = new THREE.Vector3(0, 0, 1);
        let right = new THREE.Vector3();
        let up = new THREE.Vector3();
        
        right.crossVectors(tangent, globalUp);
        
        if (right.length() < 0.001) {
            const altUp = new THREE.Vector3(1, 0, 0);
            right.crossVectors(tangent, altUp);
        }
        
        right.normalize();
        up.crossVectors(right, tangent).normalize();

        // Calculate baseline vertices (tangent to sphere - baseline radar plot)
        const baselineVertices: THREE.Vector3[] = [];
        // Calculate actual signal vertices  
        const actualVertices: THREE.Vector3[] = [];
        
        const baselineRadius = beadRadius * 1.05; // Baseline radius (tangent to sphere)
        
        for (let i = 0; i < numTracks; i++) {
            const angle = (i / numTracks) * Math.PI * 2;
            const trackValue = bead.trackValues[i];
            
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

    // Create white baseline skeleton connections between beads
    const baselineSkeletonGeometry = new THREE.BufferGeometry();
    const baselineVertices: number[] = [];
    const baselineColors: number[] = [];

    // Create radar polygon outlines for each bead (white baseline)
    const radarPolygonGeometry = new THREE.BufferGeometry();
    const radarPolygonVertices: number[] = [];
    const radarPolygonColors: number[] = [];

    // Create triangular fill areas between baseline and actual signal
    const triangleFillGeometry = new THREE.BufferGeometry();
    const triangleVertices: number[] = [];
    const triangleColors: number[] = [];
    const triangleIndices: number[] = [];

    // Build baseline skeleton connections between adjacent beads
    for (let beadIdx = 0; beadIdx < beads.length - 1; beadIdx++) {
        for (let trackIdx = 0; trackIdx < numTracks; trackIdx++) {
            const currentBaseline = beadBaselineVertices[beadIdx].baseline[trackIdx];
            const nextBaseline = beadBaselineVertices[beadIdx + 1].baseline[trackIdx];

            baselineVertices.push(
                currentBaseline.x, currentBaseline.y, currentBaseline.z,
                nextBaseline.x, nextBaseline.y, nextBaseline.z
            );

            // White color for baseline skeleton
            const whiteColor = new THREE.Color("#ffffff");
            baselineColors.push(whiteColor.r, whiteColor.g, whiteColor.b);
            baselineColors.push(whiteColor.r, whiteColor.g, whiteColor.b);
        }
    }

    // Build radar polygon outlines for each bead (baseline)
    for (let beadIdx = 0; beadIdx < beads.length; beadIdx++) {
        const beadBaseline = beadBaselineVertices[beadIdx].baseline;
        
        for (let trackIdx = 0; trackIdx < numTracks; trackIdx++) {
            const nextTrackIdx = (trackIdx + 1) % numTracks;
            
            const currentVertex = beadBaseline[trackIdx];
            const nextVertex = beadBaseline[nextTrackIdx];

            radarPolygonVertices.push(
                currentVertex.x, currentVertex.y, currentVertex.z,
                nextVertex.x, nextVertex.y, nextVertex.z
            );

            const whiteColor = new THREE.Color("#ffffff");
            radarPolygonColors.push(whiteColor.r, whiteColor.g, whiteColor.b);
            radarPolygonColors.push(whiteColor.r, whiteColor.g, whiteColor.b);
        }
    }

    // Build triangular fill areas between baseline and actual signal
    let vertexIndex = 0;
    for (let beadIdx = 0; beadIdx < beads.length - 1; beadIdx++) {
        for (let trackIdx = 0; trackIdx < numTracks; trackIdx++) {
            // Get vertices for the triangular area
            const currentBaseline = beadBaselineVertices[beadIdx].baseline[trackIdx];
            const nextBaseline = beadBaselineVertices[beadIdx + 1].baseline[trackIdx];
            const currentActual = beadBaselineVertices[beadIdx].actual[trackIdx];
            const nextActual = beadBaselineVertices[beadIdx + 1].actual[trackIdx];

            // Add all four vertices for this track section
            triangleVertices.push(
                currentBaseline.x, currentBaseline.y, currentBaseline.z, // 0
                nextBaseline.x, nextBaseline.y, nextBaseline.z,       // 1
                currentActual.x, currentActual.y, currentActual.z,     // 2
                nextActual.x, nextActual.y, nextActual.z              // 3
            );

            // Add track-specific color for all vertices
            const trackColor = new THREE.Color(TRACK_COLORS[trackIdx % TRACK_COLORS.length]);
            for (let i = 0; i < 4; i++) {
                triangleColors.push(trackColor.r, trackColor.g, trackColor.b);
            }

            // Create triangles to fill the area between baseline and actual signal
            // Triangle 1: baseline_current -> baseline_next -> actual_current
            triangleIndices.push(vertexIndex, vertexIndex + 1, vertexIndex + 2);
            // Triangle 2: baseline_next -> actual_next -> actual_current  
            triangleIndices.push(vertexIndex + 1, vertexIndex + 3, vertexIndex + 2);

            vertexIndex += 4;
        }
    }

    // Set geometry attributes
    baselineSkeletonGeometry.setAttribute('position', new THREE.Float32BufferAttribute(baselineVertices, 3));
    baselineSkeletonGeometry.setAttribute('color', new THREE.Float32BufferAttribute(baselineColors, 3));

    radarPolygonGeometry.setAttribute('position', new THREE.Float32BufferAttribute(radarPolygonVertices, 3));
    radarPolygonGeometry.setAttribute('color', new THREE.Float32BufferAttribute(radarPolygonColors, 3));

    triangleFillGeometry.setAttribute('position', new THREE.Float32BufferAttribute(triangleVertices, 3));
    triangleFillGeometry.setAttribute('color', new THREE.Float32BufferAttribute(triangleColors, 3));
    triangleFillGeometry.setIndex(triangleIndices);
    triangleFillGeometry.computeVertexNormals();

    return (
        <group>
            {/* Triangular fill areas - colored triangles between baseline and actual signal */}
            <mesh geometry={triangleFillGeometry}>
                <meshBasicMaterial
                    vertexColors
                    transparent
                    opacity={0.8}
                    side={THREE.DoubleSide}
                />
            </mesh>

            {/* Baseline skeleton connections - white lines between beads */}
            <lineSegments geometry={baselineSkeletonGeometry}>
                <lineBasicMaterial
                    vertexColors
                    linewidth={2}
                    transparent
                    opacity={0.9}
                />
            </lineSegments>

            {/* Radar plot polygon outlines - white polygons at each bead */}
            <lineSegments geometry={radarPolygonGeometry}>
                <lineBasicMaterial
                    vertexColors
                    linewidth={3}
                    transparent
                    opacity={0.9}
                />
            </lineSegments>
        </group>
    );
}

// Component for individual bead spheres with analysis results rendering
function BeadSphere({ 
    position, 
    beadData, 
    isSelected, 
    isGeneHighlighted,
    isEnhancerHighlighted,
    beadIndex,
    showAnalysisResult,
    beadEnrichmentData,
    isPromoterAnalysisActive,
    onClick 
}: { 
    position: [number, number, number]; 
    beadData: BeadData;
    isSelected: boolean;
    isGeneHighlighted: boolean;
    isEnhancerHighlighted: boolean;
    beadIndex: number;
    showAnalysisResult: boolean;
    beadEnrichmentData: {[key: number]: number};
    isPromoterAnalysisActive: boolean;
    onClick: (bead: BeadData) => void;
}) {
    // Determine bead radius - enlarge enhancer beads when highlighted or showing analysis results
    const baseBeadRadius = 3.5;
    const beadRadius = (isEnhancerHighlighted && (showAnalysisResult || !isPromoterAnalysisActive)) 
        ? baseBeadRadius * 3 
        : baseBeadRadius;
    
    // Determine bead color based on selection and highlighting
    let beadColor = "#FFFFFF"; // Default white
    if (isSelected) {
        beadColor = "#ffaa00"; // Orange for selected
    } else if (isGeneHighlighted) {
        beadColor = "#ff4444"; // Red for gene highlight
    } else if (isEnhancerHighlighted) {
        beadColor = "#D8A865"; // Gold/bronze for enhancer highlight
    }
    
    return (
        <group position={position}>
            <mesh 
                onClick={(e) => {
                    e.stopPropagation();
                    onClick(beadData);
                }}
            >
                <sphereGeometry args={[beadRadius, 16, 16]} />
                <meshStandardMaterial
                    color={beadColor}
                    transparent={isPromoterAnalysisActive && showAnalysisResult && !isEnhancerHighlighted && !isGeneHighlighted}
                    opacity={isPromoterAnalysisActive && showAnalysisResult && !isEnhancerHighlighted && !isGeneHighlighted ? 0.15 : 0.9}
                    metalness={0.3}
                    roughness={0.1}
                    emissiveIntensity={isGeneHighlighted || isEnhancerHighlighted ? 0.5 : 0.3}
                />
            </mesh>
            
            {/* Enhancer Stripes - display parallel horizontal stripes ONLY on selected enhancer beads */}
            {showAnalysisResult && isEnhancerHighlighted && (() => {
                const kValue = beadEnrichmentData[beadIndex];
                
                if (!kValue || kValue <= 0) return null;
                
                const totalStripes = Math.min(kValue, 5); // Use k value directly to determine stripe count
                
                // Calculate symmetric positions around center (y=0)
                let yPositions: number[] = [];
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
                    <>
                        {yPositions.map((yOffset, idx) => {
                            const stripeY = yOffset * beadRadius;
                            const stripeHeight = beadRadius * 0.15; // tape width
                            const thetaStart = Math.acos((stripeY + stripeHeight / 2) / beadRadius);
                            const thetaLength = Math.acos((stripeY - stripeHeight / 2) / beadRadius) - thetaStart;
                            
                            return (
                                <mesh key={`stripe-${idx}`}>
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
                    </>
                );
            })()}
            
        </group>
    );
}

// Component to render all beads with analysis results 
function BeadsDisplay({ 
    beads, 
    selectedBead, 
    onBeadClick,
    genePositions,
    enhancerBeadIndices,
    showAnalysisResult,
    beadEnrichmentData,
    isPromoterAnalysisActive,
}: { 
    beads: BeadData[];
    selectedBead: BeadData | null;
    onBeadClick: (bead: BeadData) => void;
    genePositions: number[];
    enhancerBeadIndices: number[];
    showAnalysisResult: boolean;
    beadEnrichmentData: {[key: number]: number};
    isPromoterAnalysisActive: boolean;
}) {
    const scale = 1; // Fixed scale multiplier as requested
    
    return (
        <group>
            {beads.map((bead, index) => {
                const scaledPosition: [number, number, number] = [
                    bead.position[0] * scale,
                    bead.position[1] * scale,
                    bead.position[2] * scale,
                ];
                
                return (
                    <BeadSphere 
                        key={index} 
                        position={scaledPosition} 
                        beadData={bead}
                        isSelected={selectedBead === bead}
                        isGeneHighlighted={genePositions.includes(index)}
                        isEnhancerHighlighted={enhancerBeadIndices.includes(index)}
                        beadIndex={index}
                        showAnalysisResult={showAnalysisResult}
                        beadEnrichmentData={beadEnrichmentData}
                        isPromoterAnalysisActive={isPromoterAnalysisActive}
                        onClick={onBeadClick}
                    />
                );
            })}
        </group>
    );
}

// Main 3D scene component
function ChromosomeScene({
    beads,
    selectedBead,
    onBeadClick,
    genePositions,
    enhancerBeadIndices,
    showAnalysisResult,
    beadEnrichmentData,
    isPromoterAnalysisActive,
    enhancerGroups,
    significantCombinations,
    hoveredRing,
    setHoveredRing,
    selectedKValues,
}: {
    beads: BeadData[];
    selectedBead: BeadData | null;
    onBeadClick: (bead: BeadData) => void;
    genePositions: number[];
    enhancerBeadIndices: number[];
    showAnalysisResult: boolean;
    beadEnrichmentData: {[key: number]: number};
    isPromoterAnalysisActive: boolean;
    enhancerGroups: Array<{beadIndices: number[]}>;
    significantCombinations: SignificantCombination[];
    hoveredRing: {type: string, index: number} | null;
    setHoveredRing: (ring: {type: string, index: number} | null) => void;
    selectedKValues: number[];
}) {
    return (
        <group>
            {/* Individual bead spheres */}
            <BeadsDisplay 
                beads={beads} 
                selectedBead={selectedBead}
                onBeadClick={onBeadClick}
                genePositions={genePositions}
                enhancerBeadIndices={enhancerBeadIndices}
                showAnalysisResult={showAnalysisResult}
                beadEnrichmentData={beadEnrichmentData}
                isPromoterAnalysisActive={isPromoterAnalysisActive}
            />
            
            {/* Connected pipeline with track surfaces */}
            <ChromosomePipeline beads={beads} />
            
            {/* Rings for significant combinations from API (filtered by k values) */}
            {showAnalysisResult && significantCombinations
                .map((combination, originalIdx) => {
                    // Filter by selected k values and exclude k=1
                    if (!selectedKValues.includes(combination.bead_ids.length) || combination.bead_ids.length <= 1) {
                        return null;
                    }
                    
                    const beadIds = combination.bead_ids;
                    
                    // Need at least 2 beads to form a ring
                    if (!beadIds || beadIds.length < 2) return null;
                    
                    // Get 3D coordinates for all beads in this combination
                    const points = beadIds.map(beadIdx => {
                        if (beadIdx >= beads.length) return null;
                        const bead = beads[beadIdx];
                        if (!bead) return null;
                        return new THREE.Vector3(bead.position[0], bead.position[1], bead.position[2]);
                    }).filter(p => p !== null) as THREE.Vector3[];
                    
                    if (points.length < 2) return null;
                    
                    // For 2 points, create an elliptical loop
                    let curvePoints = points;
                    if (points.length === 2) {
                        const p1 = points[0];
                        const p2 = points[1];
                        const mid = new THREE.Vector3().addVectors(p1, p2).multiplyScalar(0.5);
                        const dir = new THREE.Vector3().subVectors(p2, p1).normalize();
                        const perp = new THREE.Vector3(-dir.y, dir.x, dir.z).normalize().multiplyScalar(8);
                        const offset1 = mid.clone().add(perp);
                        const offset2 = mid.clone().sub(perp);
                        curvePoints = [p1, offset1, p2, offset2];
                    }
                    
                    const curve = new THREE.CatmullRomCurve3(curvePoints, true, 'catmullrom', 0.2);
                    const tubeGeometry = new THREE.TubeGeometry(curve, curvePoints.length * 64, 1, 16, true);
                    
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
                                onPointerOver={() => setHoveredRing({ type: 'combination', index: originalIdx })}
                                onPointerOut={() => setHoveredRing(null)}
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
    );
}

// Main component
// Component for 2D Radar Plot
function RadarPlot2D({ beadData, trackNames }: { beadData: BeadData; trackNames: string[] }) {
    const size = 200;
    const centerX = size / 2;
    const centerY = size / 2;
    const radius = 60;
    const numTracks = trackNames.length;
    
    // Calculate polygon points from origin to actual signal values
    const actualPoints = [];
    
    for (let i = 0; i < numTracks; i++) {
        const angle = (i / numTracks) * 2 * Math.PI - Math.PI / 2; // Start from top
        
        // Actual signal point from center (origin)
        const trackValue = beadData.trackValues[i] || 0;
        const actualRadius = trackValue * radius; // Direct scaling from origin
        const actualX = centerX + Math.cos(angle) * actualRadius;
        const actualY = centerY + Math.sin(angle) * actualRadius;
        actualPoints.push(`${actualX},${actualY}`);
    }
    
    return (
        <div style={{ marginTop: "15px" }}>
            <svg width={size} height={size} style={{ background: "rgba(40, 40, 40, 0.8)", borderRadius: "4px" }}>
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
                
                {/* Signal polygon from origin with gradient fill */}
                <polygon 
                    points={actualPoints.join(' ')} 
                    fill="rgba(100, 150, 255, 0.3)" 
                    stroke="#64a6ff" 
                    strokeWidth="1.5"
                />
                
                {/* Track labels */}
                {trackNames.map((name, i) => {
                    const angle = (i / numTracks) * 2 * Math.PI - Math.PI / 2;
                    const labelRadius = radius + 12;
                    const x = centerX + Math.cos(angle) * labelRadius;
                    const y = centerY + Math.sin(angle) * labelRadius;
                    return (
                        <text 
                            key={i} 
                            x={x} 
                            y={y} 
                            fill={TRACK_COLORS[i % TRACK_COLORS.length]} 
                            fontSize="8" 
                            textAnchor="middle" 
                            dominantBaseline="central"
                        >
                            {name}
                        </text>
                    );
                })}
            </svg>
        </div>
    );
}

export default function ChromosomeViewer3D({
    cellLine = "Calu3",
    chrId = "chr8",
    startValue = 127200000,
    endValue = 127750000,
    sampleId = 0,
    trackNames = ["DNase", "H3K4me1", "H3K4me3", "H3K27ac", "H3K27me3"],
    normalize = true,
}: ChromosomeViewerProps) {
    const [beads, setBeads] = useState<BeadData[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [selectedBead, setSelectedBead] = useState<BeadData | null>(null);
    const [genes, setGenes] = useState<Gene[]>([]);
    const [genesLoading, setGenesLoading] = useState(false);
    const [selectedGene, setSelectedGene] = useState<string | undefined>(undefined);
    const [tssMode, setTssMode] = useState(false);
    const [genePositions, setGenePositions] = useState<number[]>([]);
    const [genePositionLoading, setGenePositionLoading] = useState(false);
    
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
    const [beadEnrichmentData, setBeadEnrichmentData] = useState<{[key: number]: number}>({});
    const [isPromoterAnalysisActive, setIsPromoterAnalysisActive] = useState(false);
    const [enhancerGroups, setEnhancerGroups] = useState<Array<{beadIndices: number[]}>>([]);
    const [significantCombinations, setSignificantCombinations] = useState<SignificantCombination[]>([]);
    const [hoveredRing, setHoveredRing] = useState<{type: string, index: number} | null>(null);
    
    // Combination filtering states
    const [availableKValues, setAvailableKValues] = useState<number[]>([]);
    const [selectedKValues, setSelectedKValues] = useState<number[]>([]);
    const [kValuesPopoverOpen, setKValuesPopoverOpen] = useState(false);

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
        setAvailableKValues([]);
        setSelectedKValues([]);
    }, [cellLine, chrId, startValue, endValue, sampleId]);

    useEffect(() => {
        const fetchData = async () => {
            try {
                setLoading(true);

                // Fetch sample data (3D positions)
                const sampleResponse = await apiClient.getSampleData({
                    cell_line: cellLine,
                    chrId: chrId,
                    start_value: startValue,
                    end_value: endValue,
                    sampleId: sampleId,
                });

                // Fetch tracks data (binned values)
                const tracksResponse = await apiClient.getTracksBinnedData({
                    cell_line: cellLine,
                    chrId: chrId,
                    start_value: startValue,
                    end_value: endValue,
                    tracks: trackNames,
                    normalize: normalize,
                });

                // Match track values to sample positions
                const beadsData = matchBeadsToTracks(
                    sampleResponse.data,
                    tracksResponse,
                    trackNames,
                );

                setBeads(beadsData);
                setError(null);
            } catch (err) {
                setError(err instanceof Error ? err.message : "Failed to load data");
                console.error("Error loading chromosome data:", err);
            } finally {
                setLoading(false);
            }
        };

        fetchData();
    }, [cellLine, chrId, startValue, endValue, sampleId, trackNames, normalize]);

    // Fetch genes list when chromosome region changes
    useEffect(() => {
        const fetchGenes = async () => {
            try {
                setGenesLoading(true);
                const genesResponse = await apiClient.getGenesList({
                    chrId: chrId,
                    start_value: startValue,
                    end_value: endValue,
                });
                
                if (genesResponse.success) {
                    setGenes(genesResponse.genes);
                }
            } catch (err) {
                console.error("Error loading genes:", err);
                setGenes([]);
            } finally {
                setGenesLoading(false);
            }
        };

        fetchGenes();
    }, [chrId, startValue, endValue]);

    // Fetch gene positions when selected gene or TSS mode changes
    useEffect(() => {
        const fetchGenePosition = async () => {
            if (!selectedGene) {
                setGenePositions([]);
                return;
            }

            try {
                setGenePositionLoading(true);
                const genePositionResponse = await apiClient.getGenePosition({
                    cell_line: cellLine,
                    chrId: chrId,
                    start_value: startValue,
                    end_value: endValue,
                    sampleId: sampleId,
                    gene_name: selectedGene,
                    tss_mode: tssMode,
                    resolution: 5000
                });

                if (genePositionResponse.success) {
                    setGenePositions(genePositionResponse.bin_indices);
                } else {
                    setGenePositions([]);
                }
            } catch (err) {
                console.error("Error loading gene position:", err);
                setGenePositions([]);
            } finally {
                setGenePositionLoading(false);
            }
        };

        fetchGenePosition();
    }, [selectedGene, tssMode, cellLine, chrId, startValue, endValue, sampleId]);

    // Fetch enhancer bins density
    useEffect(() => {
        const fetchEnhancerBinsDensity = async () => {
            if (!cellLine || !chrId) return;
            
            try {
                setEnhancerBinsLoading(true);
                const response = await apiClient.getEnhancerBinsDensity({
                    cell_line: cellLine,
                    chrId: chrId,
                    start_value: startValue,
                    end_value: endValue,
                    resolution: 5000
                });
                
                if (response.success && response.bins_density) {
                    setEnhancerBinsDensity(response.bins_density);
                } else {
                    setEnhancerBinsDensity([]);
                }
            } catch (err) {
                console.error("Error fetching enhancer bins density:", err);
                setEnhancerBinsDensity([]);
            } finally {
                setEnhancerBinsLoading(false);
            }
        };

        fetchEnhancerBinsDensity();
    }, [cellLine, chrId, startValue, endValue]);

    // Calculate enhancer bead indices
    useEffect(() => {
        if (!selectedEnhancerBins.length || !beads.length) {
            setEnhancerBeadIndices([]);
            return;
        }

        const indices: number[] = [];
        selectedEnhancerBins.forEach(binIdx => {
            const bin = enhancerBinsDensity[binIdx];
            if (bin) {
                // Find beads that overlap with this enhancer bin
                beads.forEach((_, beadIndex) => {
                    const genomicStart = startValue + (beadIndex * 5000);
                    const genomicEnd = genomicStart + 5000;
                    
                    if (genomicStart < bin.end && genomicEnd > bin.start) {
                        indices.push(beadIndex);
                    }
                });
            }
        });
        
        setEnhancerBeadIndices(indices);
    }, [selectedEnhancerBins, enhancerBinsDensity, beads, startValue]);

    // Handle enhancer analysis
    const handleEnhancerAnalysis = async () => {
        if (!selectedEnhancerBins.length || !genePositions.length) {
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
                promoter_bead_indices: genePositions,
                resolution: 5000,
                regulation_threshold: 114.292
            });

            console.log('API Response:', response);
            
            setAnalysisData(response);
            setShowEnhancerAnalysis(true);
            
            // Process beads data - map bead_id to the k value with highest enrichment
            const mappedEnrichmentData: {[key: number]: number} = {};
            
            response.beads.forEach((bead: BeadEnrichmentData) => {
                const beadId = bead.bead_id;
                // Find the k value with the highest enrichment
                let maxK = 0;
                let maxEnrichment = 0;
                
                Object.entries(bead.enrichment).forEach(([k, enrichmentValue]) => {
                    if (enrichmentValue > maxEnrichment) {
                        maxEnrichment = enrichmentValue;
                        maxK = parseInt(k);
                    }
                });
                
                mappedEnrichmentData[beadId] = maxK; // Store the k value, not the enrichment value
            });
            
            console.log('Mapped enrichment data (k values):', mappedEnrichmentData);
            console.log('Significant combinations:', response.significant_combinations);
            
            // Update analysis result rendering data
            setBeadEnrichmentData(mappedEnrichmentData);
            
            // Transform significant combinations to enhancer groups
            const groups = response.significant_combinations.map(combo => ({
                beadIndices: combo.bead_ids
            }));
            setEnhancerGroups(groups);
            setSignificantCombinations(response.significant_combinations || []);
            
            // Extract available k values from combinations (exclude k=1)
            const kValues = [...new Set(response.significant_combinations.map(combo => combo.bead_ids.length))]
                .filter(k => k > 1)  // Exclude k=1
                .sort((a, b) => a - b);
            setAvailableKValues(kValues);
            setSelectedKValues(kValues); // Select all by default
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

    if (loading) {
        return (
            <div
                style={{
                    width: "100%",
                    height: "100vh",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    background: "#000",
                }}
            >
                <div style={{ color: "#fff", fontSize: "18px" }}>
                    Loading chromosome data...
                </div>
            </div>
        );
    }

    if (error) {
        return (
            <div
                style={{
                    width: "100%",
                    height: "100vh",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    background: "#000",
                }}
            >
                <div style={{ color: "#ff4444", fontSize: "18px" }}>Error: {error}</div>
            </div>
        );
    }

    return (
        <div style={{ width: "100%", height: "100vh", position: "relative" }}>
            <Canvas
                camera={{ position: [0, 0, 100], fov: 60 }}
                style={{ background: "#000" }}
            >
                <ChromosomeScene 
                    beads={beads} 
                    selectedBead={selectedBead}
                    onBeadClick={setSelectedBead}
                    genePositions={genePositions}
                    enhancerBeadIndices={enhancerBeadIndices}
                    showAnalysisResult={showAnalysisResult}
                    beadEnrichmentData={beadEnrichmentData}
                    isPromoterAnalysisActive={isPromoterAnalysisActive}
                    enhancerGroups={enhancerGroups}
                    significantCombinations={significantCombinations}
                    hoveredRing={hoveredRing}
                    setHoveredRing={setHoveredRing}
                    selectedKValues={selectedKValues}
                />
                <OrbitControls enableZoom={true} enablePan={true} enableRotate={true} />
            </Canvas>

            {/* Gene Selector */}
            <div
                style={{
                    position: "absolute",
                    top: "10px",
                    right: "10px",
                    background: "rgba(0, 0, 0, 0.8)",
                    color: "#fff",
                    padding: "10px",
                    borderRadius: "8px",
                    minWidth: "200px",
                }}
            >
                <div style={{ marginBottom: "8px", fontSize: "14px", fontWeight: "bold" }}>
                    Genes in Region
                </div>
                <Select
                    placeholder="Select a gene"
                    value={selectedGene}
                    onChange={setSelectedGene}
                    loading={genesLoading}
                    style={{ width: "100%", marginBottom: "8px" }}
                    showSearch
                    optionFilterProp="children"
                    filterOption={(input, option) =>
                        String(option?.label ?? '').toLowerCase().includes(input.toLowerCase())
                    }
                    notFoundContent={genesLoading ? "Loading genes..." : "No genes found in this region"}
                >
                    {genes.map((gene) => (
                        <Select.Option 
                            key={gene.symbol} 
                            value={gene.symbol}
                            label={gene.symbol}
                        >
                            <div>
                                <strong>{gene.symbol}</strong>
                                <div style={{ fontSize: "12px", color: "#888" }}>
                                    {gene.start.toLocaleString()} - {gene.end.toLocaleString()} ({gene.orientation})
                                </div>
                            </div>
                        </Select.Option>
                    ))}
                </Select>
                {selectedGene && (
                    <>
                        <div style={{ fontSize: "11px", color: "#bbb", marginBottom: "8px" }}>
                            {genes.find(g => g.symbol === selectedGene)?.length.toLocaleString()} bp length
                        </div>
                        <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                            <span style={{ fontSize: "12px" }}>TSS Mode:</span>
                            <Switch
                                checked={tssMode}
                                onChange={setTssMode}
                                loading={genePositionLoading}
                                size="small"
                            />
                            <span style={{ fontSize: "10px", color: "#999" }}>
                                {tssMode ? "Show TSS only" : "Show full gene"}
                            </span>
                        </div>
                        {genePositions.length > 0 && (
                            <div style={{ fontSize: "10px", color: "#4ecdc4", marginTop: "4px" }}>
                                {genePositions.length} bead{genePositions.length !== 1 ? 's' : ''} highlighted
                            </div>
                        )}
                    </>
                )}                
                {/* Enhancer Bins Selector */}
                {enhancerBinsDensity.length > 0 && (
                    <div style={{ marginTop: "12px", paddingTop: "12px", borderTop: "1px solid #444" }}>
                        <div style={{ marginBottom: "8px", fontSize: "14px", fontWeight: "bold" }}>
                            Enhancer Density Bins
                        </div>
                        <Popover
                            title="Select Enhancer Bins"
                            content={
                                <div style={{ minWidth: "250px", maxHeight: "300px", overflowY: "auto" }}>
                                    <div style={{ marginBottom: "12px", fontSize: "12px", color: "#666" }}>
                                        Select enhancer bins for analysis:
                                    </div>
                                    <Checkbox.Group
                                        value={selectedEnhancerBins}
                                        onChange={(checkedValues) => setSelectedEnhancerBins(checkedValues as number[])}
                                        style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}
                                    >
                                        {enhancerBinsDensity.map((bin, idx) => (
                                            <Checkbox key={idx} value={idx}>
                                                <span style={{ fontSize: "11px" }}>
                                                    {bin.start.toLocaleString()} - {bin.end.toLocaleString()}
                                                </span>
                                            </Checkbox>
                                        ))}
                                    </Checkbox.Group>
                                    
                                    {selectedEnhancerBins.length > 0 && selectedGene && (
                                        <div style={{ marginTop: "12px", paddingTop: "12px", borderTop: "1px solid #ddd" }}>
                                            <Button
                                                type="primary"
                                                size="small"
                                                block
                                                loading={enhancerAnalysisLoading}
                                                onClick={handleEnhancerAnalysis}
                                            >
                                                Analyze Enhancer-Promoter
                                            </Button>
                                        </div>
                                    )}
                                </div>
                            }
                            trigger="click"
                            open={enhancerBinsPopoverOpen}
                            onOpenChange={setEnhancerBinsPopoverOpen}
                            placement="left"
                        >
                            <Button
                                size="small"
                                loading={enhancerBinsLoading}
                                icon={<UnorderedListOutlined />}
                                style={{ width: "100%" }}
                            >
                                Enhancer Bins ({enhancerBinsDensity.length})
                            </Button>
                        </Popover>
                        
                        {selectedEnhancerBins.length > 0 && (
                            <div style={{ marginTop: "4px", fontSize: "10px", color: "#9B59B6" }}>
                                {selectedEnhancerBins.length} bin{selectedEnhancerBins.length !== 1 ? 's' : ''} selected
                            </div>
                        )}
                        
                        {showEnhancerAnalysis && analysisData && (
                            <div>
                                <div style={{ marginTop: "8px", fontSize: "10px", color: "#4ecdc4" }}>
                                    Analysis: {analysisData.beads.length} enhancers, {analysisData.significant_combinations.length} combinations  
                                </div>
                                <div style={{ marginTop: "8px", display: "flex", alignItems: "center", gap: "8px" }}>
                                    <Switch
                                        size="small"
                                        checked={showAnalysisResult}
                                        onChange={setShowAnalysisResult}
                                        disabled={!isPromoterAnalysisActive}
                                    />
                                    <span style={{ fontSize: "10px", color: "#fff" }}>Show Analysis Results</span>
                                </div>
                                
                                {/* K Values Filter */}
                                {availableKValues.length > 0 && (
                                    <div style={{ marginTop: "8px" }}>
                                        <Popover
                                            content={
                                                <div style={{ maxHeight: "200px", overflowY: "auto", padding: "8px" }}>
                                                    <div style={{ marginBottom: "8px", fontWeight: "bold" }}>
                                                        Select Combination Sizes (k):
                                                    </div>
                                                    {availableKValues.map(k => (
                                                        <div key={k} style={{ marginBottom: "4px" }}>
                                                            <Checkbox
                                                                checked={selectedKValues.includes(k)}
                                                                onChange={(e) => {
                                                                    if (e.target.checked) {
                                                                        setSelectedKValues([...selectedKValues, k].sort((a, b) => a - b));
                                                                    } else {
                                                                        setSelectedKValues(selectedKValues.filter(v => v !== k));
                                                                    }
                                                                }}
                                                            >
                                                                k = {k} ({significantCombinations.filter(c => c.bead_ids.length === k).length} combinations)
                                                            </Checkbox>
                                                        </div>
                                                    ))}
                                                    <div style={{ marginTop: "12px", display: "flex", gap: "8px" }}>
                                                        <Button
                                                            size="small"
                                                            onClick={() => setSelectedKValues(availableKValues)}
                                                        >
                                                            Select All
                                                        </Button>
                                                        <Button
                                                            size="small"
                                                            onClick={() => setSelectedKValues([])}
                                                        >
                                                            Clear All
                                                        </Button>
                                                    </div>
                                                </div>
                                            }
                                            trigger="click"
                                            open={kValuesPopoverOpen}
                                            onOpenChange={setKValuesPopoverOpen}
                                            placement="left"
                                        >
                                            <Button
                                                size="small"
                                                icon={<UnorderedListOutlined />}
                                                style={{ width: "100%" }}
                                            >
                                                Filter Combinations ({selectedKValues.length}/{availableKValues.length})
                                            </Button>
                                        </Popover>
                                        {selectedKValues.length > 0 && (
                                            <div style={{ marginTop: "4px", fontSize: "10px", color: "#4ecdc4" }}>
                                                Showing k={selectedKValues.join(', ')}
                                            </div>
                                        )}
                                    </div>
                                )}
                            </div>
                        )}
                    </div>
                )}            </div>

            {/* Legend */}
            <div
                style={{
                    position: "absolute",
                    top: "10px",
                    left: "10px",
                    background: "rgba(0, 0, 0, 0.8)",
                    color: "#fff",
                    padding: "15px",
                    borderRadius: "8px",
                    fontSize: "12px",
                    maxWidth: "200px",
                }}
            >
                <div style={{ marginBottom: "10px", fontWeight: "bold" }}>Bead Colors:</div>
                <div style={{ display: "flex", alignItems: "center", marginBottom: "4px" }}>
                    <div style={{ width: "12px", height: "12px", backgroundColor: "#FFFFFF", marginRight: "6px", borderRadius: "2px", border: "1px solid #666" }} />
                    Default
                </div>
                <div style={{ display: "flex", alignItems: "center", marginBottom: "4px" }}>
                    <div style={{ width: "12px", height: "12px", backgroundColor: "#ffaa00", marginRight: "6px", borderRadius: "2px" }} />
                    Selected
                </div>
                <div style={{ display: "flex", alignItems: "center", marginBottom: "4px" }}>
                    <div style={{ width: "12px", height: "12px", backgroundColor: "#ff4444", marginRight: "6px", borderRadius: "2px" }} />
                    Gene Region
                </div>
                <div style={{ display: "flex", alignItems: "center", marginBottom: "4px" }}>
                    <div style={{ width: "12px", height: "12px", backgroundColor: "#9B59B6", marginRight: "6px", borderRadius: "2px" }} />
                    Enhancer Bins
                </div>
                {/* <div style={{ marginTop: "10px" }}>
                    <strong>Track Colors:</strong>
                    {trackNames.map((name, i) => (
                        <div
                            key={i}
                            style={{
                                marginLeft: "10px",
                                display: "flex",
                                alignItems: "center",
                                marginTop: "4px",
                            }}
                        >
                            <div
                                style={{
                                    width: "12px",
                                    height: "12px",
                                    backgroundColor: TRACK_COLORS[i % TRACK_COLORS.length],
                                    marginRight: "6px",
                                    borderRadius: "2px",
                                }}
                            />
                            {name}
                        </div>
                    ))}
                </div> */}
                
                {/* 2D Radar Plot for selected bead */}
                {selectedBead && (
                    <RadarPlot2D 
                        beadData={selectedBead} 
                        trackNames={trackNames}
                    />
                )}
            </div>
        </div>
    );
}
