import React, { useMemo, useState, useRef, useEffect, useCallback } from 'react';
import { Canvas, useThree, useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { jsPDF } from "jspdf";
import { OrbitControls } from '@react-three/drei';
import { Button, Tooltip, ColorPicker, Switch, InputNumber, Modal, Dropdown, Splitter, Drawer, Popover, Checkbox, Slider, Spin, message } from 'antd';
import { RollbackOutlined, ClearOutlined, DownloadOutlined, AreaChartOutlined, UnorderedListOutlined, ClusterOutlined } from "@ant-design/icons";
import { CurrentChainDistanceHeatmap } from './currentChainDistanceHeatmap';
import { Chromosome3DDistance } from './chromosome3DDistance';
import { SimulatedFqHeatmap } from "./simulatedFqHeatmap";
import { apiClient } from '../api/client';
import "./Styles/chromosome3D.css";

// XYZ Axis Indicator Component
const AxisIndicator = ({ cameraRotation }) => {
    const SCALE = 1.5;  // ← change this to uniformly scale all dimensions
    const SEGMENTS = 8;

    const AXIS_LENGTH = 15 * SCALE;  // original 15
    const SHAFT_RADIUS = 0.5 * SCALE; // original 0.5
    const CONE_RADIUS = 2 * SCALE;   // original 2
    const CONE_HEIGHT = 4 * SCALE;   // original 4
    const TEXT_DISTANCE = 20 * SCALE;  // original 20
    const SPRITE_SCALE = 6 * SCALE;   // original 6

    const createTextSprite = (text, color, position) => {
        const canvas = document.createElement('canvas');
        const context = canvas.getContext('2d');
        canvas.width = 120;
        canvas.height = 120;

        context.fillStyle = color;
        context.font = 'bold 80px Arial';
        context.textAlign = 'center';
        context.textBaseline = 'middle';
        context.fillText(text, 32, 32);

        const texture = new THREE.CanvasTexture(canvas);

        return (
            <sprite position={position} scale={[SPRITE_SCALE, SPRITE_SCALE, 1]}>
                <spriteMaterial map={texture} />
            </sprite>
        );
    };

    return (
        <group rotation={cameraRotation}>

            {/* X-axis */}
            <group>
                <mesh
                    position={[AXIS_LENGTH, 0, 0]}
                    rotation={[0, 0, -Math.PI / 2]}>
                    <coneGeometry args={[CONE_RADIUS, CONE_HEIGHT, SEGMENTS]} />
                    <meshBasicMaterial color="#117A65" />
                </mesh>
                <mesh
                    position={[AXIS_LENGTH / 2, 0, 0]}
                    rotation={[0, 0, Math.PI / 2]}>
                    <cylinderGeometry args={[SHAFT_RADIUS, SHAFT_RADIUS, AXIS_LENGTH, SEGMENTS]} />
                    <meshBasicMaterial color="#117A65" />
                </mesh>
                {createTextSprite('X', '#117A65', [TEXT_DISTANCE, 0, 0])}
            </group>

            {/* Y-axis */}
            <group>
                <mesh position={[0, AXIS_LENGTH, 0]}>
                    <coneGeometry args={[CONE_RADIUS, CONE_HEIGHT, SEGMENTS]} />
                    <meshBasicMaterial color="#B9770E" />
                </mesh>
                <mesh position={[0, AXIS_LENGTH / 2, 0]}>
                    <cylinderGeometry args={[SHAFT_RADIUS, SHAFT_RADIUS, AXIS_LENGTH, SEGMENTS]} />
                    <meshBasicMaterial color="#B9770E" />
                </mesh>
                {createTextSprite('Y', '#B9770E', [0, TEXT_DISTANCE, 0])}
            </group>

            {/* Z-axis */}
            <group>
                <mesh
                    position={[0, 0, AXIS_LENGTH]}
                    rotation={[Math.PI / 2, 0, 0]}>
                    <coneGeometry args={[CONE_RADIUS, CONE_HEIGHT, SEGMENTS]} />
                    <meshBasicMaterial color="#6C3483" />
                </mesh>
                <mesh
                    position={[0, 0, AXIS_LENGTH / 2]}
                    rotation={[Math.PI / 2, 0, 0]}>
                    <cylinderGeometry args={[SHAFT_RADIUS, SHAFT_RADIUS, AXIS_LENGTH, SEGMENTS]} />
                    <meshBasicMaterial color="#6C3483" />
                </mesh>
                {createTextSprite('Z', '#6C3483', [0, 0, TEXT_DISTANCE])}
            </group>
        </group>
    );
};

// Bead Index Label Component
const BeadIndexLabel = ({ beadIndex, position }) => {
    const textTexture = useMemo(() => {
        const canvas = document.createElement('canvas');
        const context = canvas.getContext('2d');
        canvas.width = 256;
        canvas.height = 128;

        // Clear canvas with transparent background
        context.clearRect(0, 0, canvas.width, canvas.height);

        // Add background for better readability
        context.fillStyle = 'rgba(0, 0, 0, 0.8)';
        context.fillRect(0, 0, canvas.width, canvas.height);

        // Add text
        context.fillStyle = '#FFFFFF';
        context.font = '60px Arial';
        context.textAlign = 'center';
        context.textBaseline = 'middle';
        context.fillText(`# ${beadIndex}`, canvas.width / 2, canvas.height / 2);

        const texture = new THREE.CanvasTexture(canvas);
        texture.needsUpdate = true;
        return texture;
    }, [beadIndex]);

    return (
        <sprite position={position} scale={[20, 10, 1]}>
            <spriteMaterial map={textTexture} />
        </sprite>
    );
};

// Cluster Skeleton Line Component - renders solid line for mean, dashed for outlier
const ClusterSkeletonLine = ({ points, color, isDashed = false }) => {
    const lineRef = useRef();
    
    const geometry = useMemo(() => {
        if (!points || points.length < 2) return null;
        
        // Create a smooth curve through all skeleton points
        const curvePoints = points.map(p => new THREE.Vector3(p[0], p[1], p[2]));
        const curve = new THREE.CatmullRomCurve3(curvePoints, false, 'catmullrom', 0.5);
        
        // Generate enough points for smooth visualization
        const tubeGeometry = new THREE.TubeGeometry(curve, points.length * 10, isDashed ? 0.8 : 1.2, 8, false);
        return tubeGeometry;
    }, [points, isDashed]);
    
    if (!geometry) return null;
    
    if (isDashed) {
        // For dashed effect, we create multiple short segments
        const curvePoints = points.map(p => new THREE.Vector3(p[0], p[1], p[2]));
        const curve = new THREE.CatmullRomCurve3(curvePoints, false, 'catmullrom', 0.5);
        const totalLength = curve.getLength();
        const dashLength = totalLength / (points.length * 4);
        const segments = [];
        
        for (let i = 0; i < points.length * 4; i += 2) {
            const t1 = i / (points.length * 4);
            const t2 = Math.min((i + 1) / (points.length * 4), 1);
            const segmentPoints = [];
            for (let t = t1; t <= t2; t += 0.01) {
                segmentPoints.push(curve.getPointAt(Math.min(t, 1)));
            }
            if (segmentPoints.length >= 2) {
                const segmentCurve = new THREE.CatmullRomCurve3(segmentPoints);
                segments.push(segmentCurve);
            }
        }
        
        return (
            <group>
                {segments.map((segCurve, idx) => (
                    <mesh key={idx}>
                        <tubeGeometry args={[segCurve, 8, 0.6, 6, false]} />
                        <meshStandardMaterial
                            color={color}
                            emissive={color}
                            emissiveIntensity={0.3}
                            transparent
                            opacity={0.7}
                        />
                    </mesh>
                ))}
            </group>
        );
    }
    
    return (
        <mesh geometry={geometry}>
            <meshStandardMaterial
                color={color}
                emissive={color}
                emissiveIntensity={0.4}
                metalness={0.3}
                roughness={0.5}
            />
        </mesh>
    );
};

// Single Cluster Skeleton View Component with synchronized controls
const ClusterSkeletonView = ({ clusterData, clusterIndex, externalRotation, onRotationChange }) => {
    const controlsRef = useRef();
    const isDraggingRef = useRef(false);
    const lastAppliedRotationRef = useRef(null);
    
    const colors = ['#3498DB', '#E74C3C', '#2ECC71', '#F1C40F', '#9B59B6', '#1ABC9C', '#E67E22', '#34495E', '#16A085', '#C0392B'];
    const clusterColor = colors[clusterIndex % colors.length];
    
    // Apply external rotation to the camera (only when not actively dragging this cluster)
    useFrame(() => {
        if (controlsRef.current && externalRotation && !isDraggingRef.current) {
            // Only apply if rotation has changed (avoid resetting to same values)
            const rotStr = externalRotation.join(',');
            if (lastAppliedRotationRef.current !== rotStr) {
                const euler = new THREE.Euler(externalRotation[0], externalRotation[1], externalRotation[2]);
                const quaternion = new THREE.Quaternion().setFromEuler(euler);
                controlsRef.current.object.quaternion.copy(quaternion);
                controlsRef.current.update();
                lastAppliedRotationRef.current = rotStr;
            }
        }
    });
    
    // Notify parent of rotation changes (any cluster can broadcast)
    const handleControlsChange = () => {
        if (isDraggingRef.current && controlsRef.current && onRotationChange) {
            const euler = new THREE.Euler().setFromQuaternion(controlsRef.current.object.quaternion);
            const rotation = [euler.x, euler.y, euler.z];
            onRotationChange(rotation);
            // Mark this as our own rotation so we don't re-apply it
            lastAppliedRotationRef.current = rotation.join(',');
        }
    };
    
    if (!clusterData || !clusterData.mean_skeleton || !clusterData.outlier_skeleton) {
        return null;
    }
    
    return (
        <>
            <OrbitControls
                ref={controlsRef}
                enableZoom={true}
                enableRotate={true}
                enablePan={false}
                onChange={handleControlsChange}
                onStart={() => { isDraggingRef.current = true; }}
                onEnd={() => { isDraggingRef.current = false; }}
            />
            <ambientLight intensity={0.8} />
            <directionalLight position={[5, 5, 5]} intensity={1} />
            <group>
                {/* Mean Skeleton (average of normal samples) - Solid Line */}
                <ClusterSkeletonLine
                    points={clusterData.mean_skeleton}
                    color={clusterColor}
                    isDashed={false}
                />
                {/* Outlier Skeleton - Dashed Line */}
                <ClusterSkeletonLine
                    points={clusterData.outlier_skeleton}
                    color="#FF6B6B"
                    isDashed={true}
                />
                {/* Start point marker */}
                {clusterData.mean_skeleton[0] && (
                    <mesh position={clusterData.mean_skeleton[0]}>
                        <sphereGeometry args={[2.5, 16, 16]} />
                        <meshStandardMaterial color="#FFFFFF" />
                    </mesh>
                )}
                {/* End point marker */}
                {clusterData.mean_skeleton[clusterData.mean_skeleton.length - 1] && (
                    <mesh position={clusterData.mean_skeleton[clusterData.mean_skeleton.length - 1]}>
                        <sphereGeometry args={[2.5, 16, 16]} />
                        <meshStandardMaterial color="#000000" />
                    </mesh>
                )}
            </group>
        </>
    );
};

export const Chromosome3D = ({ chromosome3DExampleData, validChromosomeValidIbpData, selectedChromosomeSequence, geneSize, formatNumber, celllineName, chromosomeName, currentChromosomeSequence, chromosomefqData, chromosomeCurrentSampleDistanceVector, selectedIndex, setSelectedIndex, selectedSphereList, setSelectedSphereList, handleColorChange, distributionData, setDistributionData, isExampleMode, enhancerBeadsPositions = [] }) => {
    const scaleFactor = 0.15;
    const canvasRef = useRef();
    const controlsRef = useRef();
    const rendererRef = useRef();

    // Drawer (tutorial) related refs and state
    const canvasContainerRef = useRef();
    const colorPickerRef = useRef();
    const generateDistanceRef = useRef();
    const [drawerOpen, setDrawerOpen] = useState(false);

    const [hoveredIndex, setHoveredIndex] = useState(null);
    const [showChromosome3DDistance, setShowChromosome3DDistance] = useState(false);
    const [geneBeadSeq, setGeneBeadSeq] = useState([]);
    const [isFullGeneVisible, setIsFullGeneVisible] = useState(true);
    const [beadInfo, setBeadInfo] = useState({ chr: null, seq_start: null, seq_end: null, beadIndex: null, pairedBeadIndex: null })
    const [showBeadInfo, setShowBeadInfo] = useState(false)
    const [inputPositions, setInputPositions] = useState({ start: null, end: null });
    const [openAvgMatrixModal, setOpenAvgMatrixModal] = useState(false);
    const [chromosome3DBackgroundColor, setChromosome3DBackgroundColor] = useState('#333333');
    const [cameraRotation, setCameraRotation] = useState([0, 0, 0]);

    // Shared hover state for bidirectional highlighting
    const [hoveredHeatmapCoord, setHoveredHeatmapCoord] = useState(null);
    const [hoveredBeadsFromHeatmap, setHoveredBeadsFromHeatmap] = useState([]);
    // State for clicked heatmap coordinates
    const [clickedHeatmapCoord, setClickedHeatmapCoord] = useState(null);
    // State for enhancer visibility management
    const [selectedEnhancers, setSelectedEnhancers] = useState([]);
    const [enhancerPopoverOpen, setEnhancerPopoverOpen] = useState(false);
    // State for enhancer density bins management
    const [enhancerBinsDensity, setEnhancerBinsDensity] = useState([]);
    const [selectedEnhancerBins, setSelectedEnhancerBins] = useState([]);
    const [enhancerBinsPopoverOpen, setEnhancerBinsPopoverOpen] = useState(false);
    const [enhancerBinsLoading, setEnhancerBinsLoading] = useState(false);
    // State for bead enrichment data (from promoter beads analysis)
    const [beadEnrichmentData, setBeadEnrichmentData] = useState({});
    // State for bead percentage data (from promoter beads analysis)
    const [beadPercentageData, setBeadPercentageData] = useState({});
    // State for tracking enhancer beads close to promoter (distance < 114.292)
    const [closeEnhancerPromoterPairs, setCloseEnhancerPromoterPairs] = useState([]);
    // State for significant combinations from API (for ring visualization)
    const [significantCombinations, setSignificantCombinations] = useState([]);
    // State for tracking if promoter analysis is active
    const [isPromoterAnalysisActive, setIsPromoterAnalysisActive] = useState(false);
    // State for promoter analysis button loading
    const [promoterAnalysisLoading, setPromoterAnalysisLoading] = useState(false);
    // State for showing analysis result or original 3D view
    const [showAnalysisResult, setShowAnalysisResult] = useState(false);
    // State for tracking hovered ring (type: 'enhancer' or 'combination', index: number)
    const [hoveredRing, setHoveredRing] = useState(null);
    
    // ============ Cluster Skeleton States ============
    // State for number of k-means clusters
    const [numClusters, setNumClusters] = useState(6);
    // State for cluster skeleton data from API
    const [clusterSkeletons, setClusterSkeletons] = useState(null);
    // State for loading indicator
    const [clusterSkeletonsLoading, setClusterSkeletonsLoading] = useState(false);
    // State for showing cluster skeletons panel
    const [showClusterSkeletons, setShowClusterSkeletons] = useState(false);
    // State for synchronized rotation across all cluster skeleton views
    const [clusterSkeletonRotation, setClusterSkeletonRotation] = useState([0, 0, 0]);
    // State for cluster modal visibility
    const [clusterModalOpen, setClusterModalOpen] = useState(false);
    // Refs for cluster skeleton OrbitControls to sync rotation
    const clusterControlsRefs = useRef([]);
    // Throttle/guard refs for smoother interaction
    const lastHoveredBeadIndexRef = useRef(null);
    const lastHoveredHeatmapCoordRef = useRef({ row: null, col: null });
    const beadHoverRafRef = useRef(null);
    const heatmapHoverRafRef = useRef(null);

    // Function to open the ColorPicker programmatically
    const [colorPickerOpen, setColorPickerOpen] = useState(false);

    // State for managing multiple color pickers when heatmap is clicked
    const [heatmapClickedBeads, setHeatmapClickedBeads] = useState([]);
    const [activeColorPickerIndex, setActiveColorPickerIndex] = useState(0);
    const [isProcessingHeatmapClick, setIsProcessingHeatmapClick] = useState(false);

    const openColorPicker = () => {
        setColorPickerOpen(true);
    };

    // Function to get the default color for a bead based on its position and properties
    const getDefaultBeadColor = (index) => {
        if (!processedChromosomeData || !processedChromosomeData[index]) {
            return '#00BFFF'; // fallback to blue
        }

        const isFirst = index === 0;
        const isLast = index === processedChromosomeData.length - 1;
        const isGeneBead = processedChromosomeData[index].isGeneBead;
        const orientation = processedChromosomeData[index].orientation;

        const isGeneStart = orientation === "plus"
            ? geneBeadSeq[0] === processedChromosomeData[index].marker
            : geneBeadSeq[geneBeadSeq.length - 1] === processedChromosomeData[index].marker;

        // Gene beads shows control
        const geneBeadRender =
            geneBeadSeq.length > 0 && isFullGeneVisible
                ? isGeneBead
                : isGeneStart;

        // Check if bead is in input range
        const beadMarker = processedChromosomeData[index].marker;
        const isInInputRange =
            inputPositions.start !== null &&
            inputPositions.end !== null &&
            beadMarker >= inputPositions.start &&
            beadMarker <= inputPositions.end;

        // Return the appropriate default color based on bead type
        if (isInInputRange) {
            return '#E25822'; // orange for input range
        } else if (geneBeadRender) {
            return '#FFD700'; // gold for gene beads
        } else if (isFirst) {
            return '#FFFFFF'; // white for first bead
        } else if (isLast) {
            return '#000000'; // black for last bead
        } else {
            return '#00BFFF'; // blue for regular beads
        }
    };

    // Close ColorPicker when selectedIndex changes to null
    useEffect(() => {
        if (selectedIndex === null) {
            setColorPickerOpen(false);
        }
    }, [selectedIndex]);

    // Cleanup heatmap click processing when component unmounts or data changes
    useEffect(() => {
        return () => {
            if (isProcessingHeatmapClick) {
                setIsProcessingHeatmapClick(false);
                setHeatmapClickedBeads([]);
                setActiveColorPickerIndex(0);
                setClickedHeatmapCoord(null);
            }
        };
    }, [chromosomeCurrentSampleDistanceVector]); // Reset when heatmap data changes

    // Handle ESC key to cancel heatmap click processing
    useEffect(() => {
        const handleKeyPress = (event) => {
            if (event.key === 'Escape' && isProcessingHeatmapClick) {
                setIsProcessingHeatmapClick(false);
                setHeatmapClickedBeads([]);
                setActiveColorPickerIndex(0);
                setColorPickerOpen(false);
                setSelectedIndex(null);
                setClickedHeatmapCoord(null);
            }
        };

        document.addEventListener('keydown', handleKeyPress);
        return () => {
            document.removeEventListener('keydown', handleKeyPress);
        };
    }, [isProcessingHeatmapClick]);

    // (Replaced tour with a simple Drawer tutorial showing an image)

    // Reset promoter analysis state when switching from Promoter to Gene mode or when gene selection changes
    useEffect(() => {
        // Reset analysis state when switching to Gene mode (isFullGeneVisible becomes true)
        // or when gene selection changes (geneBeadSeq changes)
        if (isPromoterAnalysisActive) {
            if (isFullGeneVisible || geneBeadSeq.length === 0) {
                // Switching to Gene mode or gene deselected - reset analysis state
                setIsPromoterAnalysisActive(false);
                setShowAnalysisResult(false);
                setBeadEnrichmentData({});
                setBeadPercentageData({});
                setCloseEnhancerPromoterPairs([]);
                setSignificantCombinations([]);
            }
        }
    }, [isFullGeneVisible, geneBeadSeq, isPromoterAnalysisActive]);

    // Fetch enhancer bins density when component loads or parameters change
    useEffect(() => {
        if (celllineName && chromosomeName && selectedChromosomeSequence && !isFullGeneVisible) {
            fetchEnhancerBinsDensity();
        }
    }, [celllineName, chromosomeName, selectedChromosomeSequence, isFullGeneVisible, fetchEnhancerBinsDensity]);

    // ============ Cluster Skeleton Functions ============
    // Function to fetch cluster skeletons from API
    const fetchClusterSkeletons = useCallback(async () => {
        if (!celllineName || !chromosomeName || !selectedChromosomeSequence) {
            message.warning('Please select a cell line and chromosome first');
            return;
        }
        
        setClusterSkeletonsLoading(true);
        try {
            const response = await fetch('/api/getClusterSkeletons', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    cell_line: celllineName,
                    chromosome_name: chromosomeName,
                    sequences: selectedChromosomeSequence,
                    n_clusters: numClusters,
                    contamination: 0.05,
                    is_example: isExampleMode(celllineName, chromosomeName, selectedChromosomeSequence)
                })
            });
            
            const data = await response.json();
            
            if (data.error) {
                message.error(data.error);
                setClusterSkeletons(null);
            } else {
                setClusterSkeletons(data);
                setShowClusterSkeletons(true);
                setClusterModalOpen(false);
                message.success(`Generated ${data.clusters?.length || 0} cluster skeletons`);
            }
        } catch (error) {
            console.error('Error fetching cluster skeletons:', error);
            message.error('Failed to fetch cluster skeletons');
        } finally {
            setClusterSkeletonsLoading(false);
        }
    }, [celllineName, chromosomeName, selectedChromosomeSequence, numClusters, isExampleMode]);

    // ============ Enhancer Bins Density Functions ============
    // Function to fetch enhancer bins density from API
    const fetchEnhancerBinsDensity = useCallback(async () => {
        if (!celllineName || !chromosomeName || !selectedChromosomeSequence) return;
        
        setEnhancerBinsLoading(true);
        
        try {
            const response = await apiClient.getEnhancerBinsDensity({
                cell_line: celllineName,
                chrId: chromosomeName,
                start_value: selectedChromosomeSequence.start,
                end_value: selectedChromosomeSequence.end,
                resolution: 5000
            });
            
            if (response.success && response.bins_density) {
                setEnhancerBinsDensity(response.bins_density);
                console.log('Enhancer bins density fetched:', response);
            } else {
                console.warn('No enhancer bins density data found:', response.message || 'Unknown error');
                setEnhancerBinsDensity([]);
            }
        } catch (error) {
            console.error('Error fetching enhancer bins density:', error);
            setEnhancerBinsDensity([]);
        } finally {
            setEnhancerBinsLoading(false);
        }
    }, [celllineName, chromosomeName, selectedChromosomeSequence]);

    // Function to handle enhancer bins analysis (similar to promoter analysis)
    const handleEnhancerBinsDensityAnalysis = useCallback(async () => {
        if (!selectedEnhancerBins.length || !geneBeadSeq.length) {
            console.warn('No enhancer bins or gene beads selected for analysis');
            return;
        }

        setPromoterAnalysisLoading(true);

        try {
            const targetGeneBead = currentChromosomeSequence.sampleId;
            const promoterBeadIndices = geneBeadSeq.map(bead => bead.beadIndex);
            
            const response = await apiClient.enhancerPromoterAnalysis({
                cell_line: celllineName,
                chrId: chromosomeName,
                start_value: selectedChromosomeSequence.start,
                end_value: selectedChromosomeSequence.end,
                sampleId: targetGeneBead,
                enhancer_indices: selectedEnhancerBins,
                promoter_bead_indices: promoterBeadIndices,
                resolution: 5000,
                regulation_threshold: 114.292
            });

            if (response.success) {
                // Set the enrichment and percentage data for visualization
                setBeadEnrichmentData(response.enrichment_data || {});
                setBeadPercentageData(response.percentage_data || {});
                setCloseEnhancerPromoterPairs(response.enhancer_pairs || []);
                setSignificantCombinations(response.significant_combinations || []);
                setIsPromoterAnalysisActive(true);
                
                console.log('Enhancer bins density analysis completed:', response);
                // Auto-show analysis results
                setShowAnalysisResult(true);
            } else {
                console.warn('Enhancer analysis failed:', response.message || 'Unknown error');
            }
        } catch (error) {
            console.error('Error performing enhancer bins density analysis:', error);
        } finally {
            setPromoterAnalysisLoading(false);
        }
    }, [selectedEnhancerBins, geneBeadSeq, celllineName, chromosomeName, selectedChromosomeSequence, currentChromosomeSequence]);

    // Handle synchronized rotation across cluster skeleton views
    const handleClusterRotationChange = useCallback((rotation) => {
        setClusterSkeletonRotation(rotation);
    }, []);

    const step = 5000;
    const newStart = Math.ceil(selectedChromosomeSequence.start / step) * step;
    const downloadItems = [
        {
            key: '1',
            label: 'Download PNG',
        },
        {
            key: '2',
            label: 'Download PDF',
        }
    ]

    const modalStyles = {
        body: {
            height: '40vh'
        },
    };

    const presetColors = [
        {
            label: 'Theme Colors',
            colors: [
                '#ff4d4f', // Red
                '#ff7a45', // Orange
                '#ffc53d', // Yellow
                '#73d13d', // Green
                '#36cfc9', // Cyan
                '#40a9ff', // Blue
                '#9254de', // Purple
                '#000000', // Black
            ],
            key: 'custom',
        },
    ];

    useMemo(() => {
        if (geneSize.start > 0 && geneSize.end > 0) {
            const geneStart = Math.floor(geneSize.start / step) * step;
            const geneEnd = Math.ceil(geneSize.end / step) * step;
            const result = [];
            for (let i = geneStart; i <= geneEnd; i += step) {
                result.push(i);
            }
            setGeneBeadSeq(result);
        } else {
            setGeneBeadSeq([]);
        }
    }, [geneSize]);

    useEffect(() => {
        if (rendererRef.current && rendererRef.current.gl) {
            const { gl } = rendererRef.current;
            gl.setClearColor(new THREE.Color(chromosome3DBackgroundColor), 1);
        }
    }, [chromosome3DBackgroundColor]);

    const processedChromosomeData = useMemo(() => {
        return chromosome3DExampleData
            .slice()
            .sort((a, b) => a.pid - b.pid)
            .map((data, index) => {
                const marker = newStart + index * step; // Start ibp
                const isValid = validChromosomeValidIbpData.includes(marker); // Whether the current bead exists
                const isGeneBead = geneBeadSeq.includes(marker); // Whether the bead in the selected gene sequences
                const orientation = geneSize.orientation;

                return {
                    ...data,
                    orientation,
                    marker,
                    isValid,
                    isGeneBead
                };
            });
    }, [chromosome3DExampleData, validChromosomeValidIbpData, geneBeadSeq]);

    const coordinates = useMemo(() => {
        return processedChromosomeData.map((data) => {
            const x = data.x * scaleFactor;
            const y = data.y * scaleFactor;
            const z = data.z * scaleFactor;
            return new THREE.Vector3(x, y, z);
        });
    }, [processedChromosomeData]);

    // Initialize selected enhancers when enhancerBeadsPositions changes
    useEffect(() => {
        if (enhancerBeadsPositions && enhancerBeadsPositions.length > 0) {
            // Pre-select all enhancers (shown when in Promoter mode)
            setSelectedEnhancers(enhancerBeadsPositions.map((_, idx) => idx));
        } else {
            setSelectedEnhancers([]);
        }
    }, [enhancerBeadsPositions]);

    // Convert enhancer genomic positions to bead indices (only shown in Promoter mode)
    const enhancerBeadIndices = useMemo(() => {
        if (isFullGeneVisible || !enhancerBeadsPositions || enhancerBeadsPositions.length === 0) {
            return [];
        }
        
        const indices = [];
        enhancerBeadsPositions.forEach((enhancer, enhancerIdx) => {
            // Only include if this enhancer is selected
            if (!selectedEnhancers.includes(enhancerIdx)) {
                return;
            }
            
            // Find which bead index corresponds to this genomic position
            processedChromosomeData.forEach((data, index) => {
                // Check if the enhancer overlaps with this bead's marker position
                if (data.marker >= enhancer.start && data.marker < enhancer.end) {
                    indices.push(index);
                }
            });
        });
        
        return indices;
    }, [isFullGeneVisible, enhancerBeadsPositions, processedChromosomeData, selectedEnhancers]);

    // Convert enhancer bins density positions to bead indices (only shown in Promoter mode)
    const enhancerBinsDensityBeadIndices = useMemo(() => {
        if (isFullGeneVisible || !enhancerBinsDensity || enhancerBinsDensity.length === 0) {
            return [];
        }
        
        const indices = [];
        enhancerBinsDensity.forEach((bin, binIdx) => {
            // Only include if this bin is selected
            if (!selectedEnhancerBins.includes(binIdx)) {
                return;
            }
            
            // Find which bead index corresponds to this genomic position
            processedChromosomeData.forEach((data, index) => {
                // Check if the enhancer bin overlaps with this bead's marker position
                if (data.marker >= bin.start && data.marker < bin.end) {
                    indices.push(index);
                }
            });
        });
        
        return indices;
    }, [isFullGeneVisible, enhancerBinsDensity, processedChromosomeData, selectedEnhancerBins]);

    // Compute enhancer groups with their bead indices for ring visualization
    // This includes both multi-bead enhancers and groups of close enhancer-promoter beads
    const enhancerGroups = useMemo(() => {
        if (isFullGeneVisible || !enhancerBeadsPositions || enhancerBeadsPositions.length === 0) {
            return [];
        }
        
        const groups = [];
        enhancerBeadsPositions.forEach((enhancer, enhancerIdx) => {
            // Only include if this enhancer is selected
            if (!selectedEnhancers.includes(enhancerIdx)) {
                return;
            }
            
            // Find all bead indices for this enhancer
            const beadIndices = [];
            processedChromosomeData.forEach((data, index) => {
                if (data.marker >= enhancer.start && data.marker < enhancer.end) {
                    beadIndices.push(index);
                }
            });
            
            // Only create groups with 2 or more beads (to form a meaningful ring)
            if (beadIndices.length >= 2) {
                groups.push({
                    enhancerIdx,
                    beadIndices: beadIndices.sort((a, b) => a - b),
                    start: enhancer.start,
                    end: enhancer.end,
                    type: 'multi-bead'
                });
            }
        });
        
        return groups;
    }, [isFullGeneVisible, enhancerBeadsPositions, processedChromosomeData, selectedEnhancers]);

    const blendColors = (color1, color2) => {
        const color1Obj = new THREE.Color(color1);
        const color2Obj = new THREE.Color(color2);

        const blendedColor = new THREE.Color();
        blendedColor.r = (color1Obj.r + color2Obj.r) / 2;
        blendedColor.g = (color1Obj.g + color2Obj.g) / 2;
        blendedColor.b = (color1Obj.b + color2Obj.b) / 2;

        return blendedColor;
    }

    const onClickDownloadItem = ({ key }) => {
        if (key === '1') {
            downloadImage();
        }

        if (key === '2') {
            downloadPDF();
        }
    }

    const downloadImage = () => {
        if (rendererRef.current && rendererRef.current.gl) {
            const { gl, scene, camera } = rendererRef.current;
            const scale = 5;
            const width = window.innerWidth * scale;
            const height = window.innerHeight * scale;

            const exportCamera = camera.clone();
            exportCamera.aspect = width / height;
            exportCamera.updateProjectionMatrix();

            const renderTarget = new THREE.WebGLRenderTarget(width, height, {
                minFilter: THREE.LinearFilter,
                magFilter: THREE.LinearFilter,
                format: THREE.RGBAFormat,
                samples: 8,
                stencilBuffer: false
            });
            renderTarget.texture.colorSpace = THREE.SRGBColorSpace;

            const originalRenderTarget = gl.getRenderTarget();
            const originalSize = gl.getSize(new THREE.Vector2());
            const originalPixelRatio = gl.getPixelRatio();

            gl.setRenderTarget(renderTarget);
            gl.setSize(width, height);
            gl.setPixelRatio(1);
            gl.setClearColor(new THREE.Color(chromosome3DBackgroundColor), 1);
            gl.clear();

            gl.render(scene, exportCamera);

            const buffer = new Uint8ClampedArray(width * height * 4);
            gl.readRenderTargetPixels(renderTarget, 0, 0, width, height, buffer);

            // flip element vertically
            flipY(buffer, width, height);

            // create a canvas element to convert the pixel data to an image
            const exportCanvas = document.createElement('canvas');
            exportCanvas.width = width;
            exportCanvas.height = height;
            const ctx = exportCanvas.getContext('2d');
            const imageData = new ImageData(buffer, width, height);
            ctx.putImageData(imageData, 0, 0);

            gl.setRenderTarget(originalRenderTarget);
            gl.setSize(originalSize.x, originalSize.y);
            gl.setPixelRatio(originalPixelRatio);

            // create a blob from the canvas and trigger a download
            exportCanvas.toBlob((blob) => {
                const link = document.createElement('a');
                link.href = URL.createObjectURL(blob);
                link.download = `chromosome_3d_${Date.now()}.png`;
                link.click();
            });

            renderTarget.dispose();
        }
    };

    const downloadPDF = () => {
        if (rendererRef.current && rendererRef.current.gl) {
            const { gl, scene, camera } = rendererRef.current;
            const scale = 5;
            const width = window.innerWidth * scale;
            const height = window.innerHeight * scale;

            const exportCamera = camera.clone();
            exportCamera.aspect = width / height;
            exportCamera.updateProjectionMatrix();

            const renderTarget = new THREE.WebGLRenderTarget(width, height, {
                minFilter: THREE.LinearFilter,
                magFilter: THREE.LinearFilter,
                format: THREE.RGBAFormat,
                samples: 8,
                stencilBuffer: false
            });
            renderTarget.texture.colorSpace = THREE.SRGBColorSpace;

            const originalRenderTarget = gl.getRenderTarget();
            const originalSize = gl.getSize(new THREE.Vector2());
            const originalPixelRatio = gl.getPixelRatio();

            gl.setRenderTarget(renderTarget);
            gl.setSize(width, height);
            gl.setPixelRatio(1);
            gl.setClearColor(new THREE.Color(chromosome3DBackgroundColor), 1);
            gl.clear();

            gl.render(scene, exportCamera);

            const buffer = new Uint8ClampedArray(width * height * 4);
            gl.readRenderTargetPixels(renderTarget, 0, 0, width, height, buffer);

            flipY(buffer, width, height);

            const exportCanvas = document.createElement('canvas');
            exportCanvas.width = width;
            exportCanvas.height = height;
            const ctx = exportCanvas.getContext('2d');
            const imageData = new ImageData(buffer, width, height);
            ctx.putImageData(imageData, 0, 0);

            gl.setRenderTarget(originalRenderTarget);
            gl.setSize(originalSize.x, originalSize.y);
            gl.setPixelRatio(originalPixelRatio);

            exportCanvas.toBlob((blob) => {
                const reader = new FileReader();
                reader.onloadend = () => {
                    const imgData = reader.result;

                    const pdf = new jsPDF({
                        orientation: width > height ? 'landscape' : 'portrait',
                        unit: 'px',
                        format: [width, height]
                    });

                    pdf.addImage(imgData, 'PNG', 0, 0, width, height);
                    pdf.save(`chromosome_3d_${Date.now()}.pdf`);
                };
                reader.readAsDataURL(blob);
            });

            renderTarget.dispose();
        }
    };

    // fli[ the image vertically
    const flipY = (buffer, width, height) => {
        const bytesPerRow = width * 4;
        const halfHeight = Math.floor(height / 2);
        const temp = new Uint8ClampedArray(bytesPerRow);
        for (let y = 0; y < halfHeight; y++) {
            const topOffset = y * bytesPerRow;
            const bottomOffset = (height - y - 1) * bytesPerRow;

            temp.set(buffer.slice(topOffset, topOffset + bytesPerRow));
            buffer.copyWithin(topOffset, bottomOffset, bottomOffset + bytesPerRow);
            buffer.set(temp, bottomOffset);
        }
    }

    const handleInputLocation = (value, field) => {
        setInputPositions(prev => ({
            ...prev,
            [field]: value
        }));
    };

    const resetView = () => {
        if (controlsRef.current) {
            controlsRef.current.reset();
        }
    };

    const resetSelectedBead = () => {
        setHoveredIndex(null);
        setSelectedIndex(null);
        setHoveredHeatmapCoord(null);
        setHoveredBeadsFromHeatmap([]);
        setSelectedSphereList((prev) =>
            Object.keys(prev).reduce((acc, key) => {
                acc[key] = {};
                return acc;
            }, {})
        );
        // Clear distribution data when beads are reset
        setDistributionData({});
    };

    const mapHeatmapCoordToBeads = (row, col) => {
        // Each heatmap cell corresponds to two beads: one at row index and one at col index
        return [row, col];
    };

    const mapBeadToHeatmapCoord = (beadIndex) => {
        return { row: beadIndex, col: beadIndex };
    };

    // Handler for heatmap hover events
    const handleHeatmapHover = (row, col) => {
        const prev = lastHoveredHeatmapCoordRef.current;
        if (prev && prev.row === row && prev.col === col) return;
        lastHoveredHeatmapCoordRef.current = { row, col };

        if (heatmapHoverRafRef.current) cancelAnimationFrame(heatmapHoverRafRef.current);
        heatmapHoverRafRef.current = requestAnimationFrame(() => {
            if (row !== null && col !== null) {
                setHoveredHeatmapCoord({ row, col });
                const beadIndices = mapHeatmapCoordToBeads(row, col);
                setHoveredBeadsFromHeatmap(beadIndices);

                // Show info for the primary bead (row index) and paired bead (col index)
                if (processedChromosomeData && processedChromosomeData[row]) {
                    setBeadInfo({
                        chr: processedChromosomeData[row].chrid,
                        seq_start: newStart + row * step,
                        seq_end: newStart + row * step + step,
                        beadIndex: row,
                        pairedBeadIndex: col
                    });
                    setShowBeadInfo(true);
                    setHoveredIndex(row);
                }
            } else {
                setHoveredHeatmapCoord(null);
                setHoveredBeadsFromHeatmap([]);
                setShowBeadInfo(false);
                setHoveredIndex(null);
            }
        });
    };

    // Handler for heatmap click events
    const handleHeatmapClick = (row, col) => {
        if (row === null || col === null || isProcessingHeatmapClick) return;

        // Set clicked coordinates for visual feedback
        setClickedHeatmapCoord({ row, col });

        // Get the bead indices that correspond to this heatmap cell
        const beadIndices = mapHeatmapCoordToBeads(row, col);

        // Filter out duplicate indices (when row === col)
        const uniqueBeadIndices = [...new Set(beadIndices)];

        // Filter out invalid bead indices
        const validBeadIndices = uniqueBeadIndices.filter(index =>
            index >= 0 && index < processedChromosomeData.length
        );

        if (validBeadIndices.length === 0) return;

        // Set up sequential color picker opening
        setHeatmapClickedBeads(validBeadIndices);
        setActiveColorPickerIndex(0);
        setIsProcessingHeatmapClick(true);

        // Select the first bead and open its color picker
        setSelectedIndex(validBeadIndices[0]);
        setColorPickerOpen(true);
    };

    // Handler for 3D bead hover events
    const handle3DBeadHover = (beadIndex) => {
        if (lastHoveredBeadIndexRef.current === beadIndex) return;
        lastHoveredBeadIndexRef.current = beadIndex;

        if (beadHoverRafRef.current) cancelAnimationFrame(beadHoverRafRef.current);
        beadHoverRafRef.current = requestAnimationFrame(() => {
            if (beadIndex !== null) {
                const heatmapCoord = mapBeadToHeatmapCoord(beadIndex);
                setHoveredHeatmapCoord(heatmapCoord);
                // Clear heatmap-triggered bead highlighting since we're now hovering directly on a bead
                setHoveredBeadsFromHeatmap([]);
            } else {
                setHoveredHeatmapCoord(null);
                setHoveredBeadsFromHeatmap([]);
            }
        });
    };

    const handleResetSelect = (index) => {
        if (selectedSphereList[celllineName]?.[index]?.color) {
            // Reset the sphere's color
            setSelectedSphereList((prev) => {
                const updatedList = { ...prev };
                if (updatedList[celllineName]) {
                    updatedList[celllineName] = { ...updatedList[celllineName] };
                    delete updatedList[celllineName][index];
                }
                return updatedList;
            });
        } else {
            setSelectedIndex(null);
        }
    };

    const handlePromoterBeadsAnalysis = () => {
        // Start loading
        setPromoterAnalysisLoading(true);
        // Automatically switch to Promoter view
        setIsFullGeneVisible(false);
        // Activate analysis mode
        setIsPromoterAnalysisActive(true);
        
        // Get promoter position index based on gene orientation
        let promoterMarker;
        if (geneSize.orientation === 'plus') {
            promoterMarker = geneBeadSeq[0]; // First bead for plus orientation
        } else {
            promoterMarker = geneBeadSeq[geneBeadSeq.length - 1]; // Last bead for minus orientation
        }

        // Find the bead index for the promoter marker
        const promoterPositionIndex = processedChromosomeData.findIndex(
            data => data.marker === promoterMarker
        );

        if (promoterPositionIndex === -1) {
            console.error('Promoter position not found');
            setPromoterAnalysisLoading(false);
            return;
        }

        // Convert selected enhancers to their bead indices
        const enhancerIndexs = [];
        selectedEnhancers.forEach(enhancerIdx => {
            const enhancer = enhancerBeadsPositions[enhancerIdx];
            processedChromosomeData.forEach((data, index) => {
                if (data.marker >= enhancer.start && data.marker < enhancer.end) {
                    enhancerIndexs.push(index);
                }
            });
        });

        // Remove duplicates
        const uniqueEnhancerIndexs = [...new Set(enhancerIndexs)];

        // Make API call
        fetch('/api/getPromoterBeadsAnalysis', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                cell_line: celllineName,
                chromosome_name: chromosomeName,
                sequences: currentChromosomeSequence,
                enhancer_indexs: uniqueEnhancerIndexs,
                promoter_position_index: promoterPositionIndex,
                is_example: isExampleMode(celllineName, chromosomeName, currentChromosomeSequence)
            })
        })
        .then(res => res.json())
        .then(data => {
            // Process enrichment data for each bead
            const enrichmentData = {};
            const percentageData = {};
            
            // The API returns data in format: { beads: [...], target_index: ... }
            if (data && data.beads && Array.isArray(data.beads)) {
                data.beads.forEach(beadData => {
                    const beadIndex = beadData.bead_id;
                    
                    if (beadData.enrichment && typeof beadData.enrichment === 'object') {
                        let maxScore = -1;
                        let maxK = 0;
                        
                        // Find the k with the highest enrichment score
                        Object.keys(beadData.enrichment).forEach(k => {
                            const score = beadData.enrichment[k];
                            if (score > maxScore) {
                                maxScore = score;
                                maxK = parseInt(k);
                            }
                        });
                        
                        // Store the highest k value for this bead
                        if (maxK > 0) {
                            enrichmentData[beadIndex] = maxK;
                        }
                    }
                    
                    // Process percentage data
                    if (beadData.percentage && typeof beadData.percentage === 'object') {
                        let maxPercentage = -1;
                        let maxK = 0;
                        
                        // Find the k with the highest percentage
                        Object.keys(beadData.percentage).forEach(k => {
                            const percentage = beadData.percentage[k];
                            if (percentage > maxPercentage) {
                                maxPercentage = percentage;
                                maxK = parseInt(k);
                            }
                        });
                        
                        // Store the highest k value for this bead based on percentage
                        if (maxK > 0) {
                            percentageData[beadIndex] = maxK;
                        }
                    }
                });
            }
            
            setBeadEnrichmentData(enrichmentData);
            setBeadPercentageData(percentageData);
            
            // Store significant combinations for ring visualization
            if (data && data.significant_combinations && Array.isArray(data.significant_combinations)) {
                setSignificantCombinations(data.significant_combinations);
            } else {
                setSignificantCombinations([]);
            }
            
            // Calculate distances in current 3D structure between enhancers and promoter
            const DISTANCE_THRESHOLD = 114.292;
            const closePairs = [];
            
            // Get promoter position in 3D
            const promoterData = processedChromosomeData[promoterPositionIndex];
            if (promoterData) {
                const promoterPos = {
                    x: promoterData.x,
                    y: promoterData.y,
                    z: promoterData.z
                };
                
                // Check each enhancer bead
                uniqueEnhancerIndexs.forEach(enhancerIdx => {
                    const enhancerData = processedChromosomeData[enhancerIdx];
                    if (enhancerData) {
                        const enhancerPos = {
                            x: enhancerData.x,
                            y: enhancerData.y,
                            z: enhancerData.z
                        };
                        
                        // Calculate Euclidean distance using original coordinates
                        const dx = enhancerPos.x - promoterPos.x;
                        const dy = enhancerPos.y - promoterPos.y;
                        const dz = enhancerPos.z - promoterPos.z;
                        const distance = Math.sqrt(dx * dx + dy * dy + dz * dz);
                        
                        if (distance < DISTANCE_THRESHOLD) {
                            closePairs.push({
                                enhancerIdx,
                                promoterIdx: promoterPositionIndex,
                                distance: distance.toFixed(2)
                            });
                        }
                    }
                });
                
                setCloseEnhancerPromoterPairs(closePairs);
            }
            
            // Enable showing analysis results by default after successful analysis
            setShowAnalysisResult(true);
            
            // Stop loading
            setPromoterAnalysisLoading(false);
        })
        .catch(error => {
            console.error('Error fetching promoter beads analysis:', error);
            // Stop loading on error
            setPromoterAnalysisLoading(false);
        });
    };

    return (
        <div style={{ width: '100%', height: '100%', position: 'relative' }}>
            <div style={{
                width: 'calc(100% - 20px)',
                position: 'absolute',
                top: 10,
                right: 10,
                zIndex: 20,
                display: 'flex',
                flexDirection: 'column',
                pointerEvents: 'none'
            }}>
                {/* Container for buttons */}
                <div style={{
                    display: 'flex',
                    gap: '5px',
                    justifyContent: 'flex-end',
                    flexWrap: 'wrap',
                }}>
                    {/* location selection and gene switch function */}
                    <div className='buttonGroup' style={{ pointerEvents: 'auto' }}>
                        <span style={{ color: 'white', userSelect: 'none' }}>Locations: </span>
                        <InputNumber size='small' min={selectedChromosomeSequence.start} max={selectedChromosomeSequence.end} value={inputPositions.start} controls={false} placeholder='start' onChange={value => handleInputLocation(value, 'start')} />
                        <span style={{ color: 'white', userSelect: 'none' }}>~</span>
                        <InputNumber size='small' min={selectedChromosomeSequence.start} max={selectedChromosomeSequence.end} value={inputPositions.end} controls={false} placeholder='end' onChange={value => handleInputLocation(value, 'end')} />
                    </div>
                    {/* icon control group */}
                    <div className='buttonGroup' style={{ pointerEvents: 'auto' }}>
                        <Switch
                            checkedChildren="Genes"
                            unCheckedChildren="Promoter"
                            disabled={geneBeadSeq.length === 0}
                            checked={isFullGeneVisible}
                            style={{
                                backgroundColor: isFullGeneVisible ? '#DAA520' : '#262626'
                            }}
                            onChange={() => setIsFullGeneVisible(!isFullGeneVisible)}
                        />
                        {/* Enhancer list button with popover (always visible, disabled when not in Promoter mode) */}
                        {enhancerBeadsPositions && enhancerBeadsPositions.length > 0 && (
                            <div className='buttonGroup' style={{ pointerEvents: 'auto' }}>
                                <Popover
                                    content={
                                        <div style={{ minWidth: '200px' }}>
                                            <div style={{ maxHeight: '300px', overflowY: 'auto' }}>
                                                <div style={{ marginBottom: '8px', fontWeight: 'bold', borderBottom: '1px solid #d9d9d9', paddingBottom: '8px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                                    <span>Enhancer Regions</span>
                                                    <Checkbox
                                                        checked={showAnalysisResult}
                                                        onChange={(e) => setShowAnalysisResult(e.target.checked)}
                                                        disabled={!isPromoterAnalysisActive}
                                                    />
                                                </div>
                                                <Checkbox.Group
                                                    value={selectedEnhancers}
                                                    onChange={(checkedValues) => setSelectedEnhancers(checkedValues)}
                                                    style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}
                                                >
                                                    {enhancerBeadsPositions.map((enhancer, idx) => (
                                                        <Checkbox key={idx} value={idx}>
                                                            {formatNumber(enhancer.start)} - {formatNumber(enhancer.end)}
                                                        </Checkbox>
                                                    ))}
                                                </Checkbox.Group>
                                            </div>
                                            <div style={{ marginTop: '12px', paddingTop: '12px', borderTop: '1px solid #d9d9d9' }}>
                                                <Button
                                                    color="primary"
                                                    variant="outlined"
                                                    size="small"
                                                    block
                                                    loading={promoterAnalysisLoading}
                                                    disabled={selectedEnhancers.length === 0 || geneBeadSeq.length === 0}
                                                    onClick={handlePromoterBeadsAnalysis}
                                                >
                                                    Analyze Promoter Beads
                                                </Button>
                                            </div>
                                        </div>
                                    }
                                    trigger="click"
                                    open={enhancerPopoverOpen}
                                    onOpenChange={(visible) => setEnhancerPopoverOpen(visible)}
                                    placement="bottom"
                                >
                                    <Tooltip
                                        title={<span style={{ color: 'black' }}>Show/hide enhancer beads</span>}
                                        color='white'
                                    >
                                        <Button
                                            style={{
                                                fontSize: 15,
                                                cursor: isFullGeneVisible ? "not-allowed" : "pointer",
                                            }}
                                            size='small'
                                            disabled={isFullGeneVisible}
                                            icon={<UnorderedListOutlined />}
                                        />
                                    </Tooltip>
                                </Popover>
                            </div>
                        )}
                        {/* Enhancer bins density button with popover (only visible when not in Gene mode) */}
                        {!isFullGeneVisible && enhancerBinsDensity.length > 0 && (
                            <div className='buttonGroup' style={{ pointerEvents: 'auto' }}>
                                <Popover
                                    content={
                                        <div style={{ minWidth: '200px' }}>
                                            <div style={{ maxHeight: '300px', overflowY: 'auto' }}>
                                                <div style={{ marginBottom: '8px', fontWeight: 'bold', borderBottom: '1px solid #d9d9d9', paddingBottom: '8px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                                    <span>Enhancer Density Bins</span>
                                                    <Checkbox
                                                        checked={showAnalysisResult}
                                                        onChange={(e) => setShowAnalysisResult(e.target.checked)}
                                                        disabled={!isPromoterAnalysisActive}
                                                    />
                                                </div>
                                                <Checkbox.Group
                                                    value={selectedEnhancerBins}
                                                    onChange={(checkedValues) => setSelectedEnhancerBins(checkedValues)}
                                                    style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}
                                                >
                                                    {enhancerBinsDensity.map((bin, idx) => (
                                                        <Checkbox key={idx} value={idx}>
                                                            {formatNumber(bin.start)} - {formatNumber(bin.end)}
                                                        </Checkbox>
                                                    ))}
                                                </Checkbox.Group>
                                            </div>
                                            <div style={{ marginTop: '12px', paddingTop: '12px', borderTop: '1px solid #d9d9d9' }}>
                                                <Button
                                                    color="primary"
                                                    variant="outlined"
                                                    size="small"
                                                    block
                                                    loading={promoterAnalysisLoading}
                                                    disabled={selectedEnhancerBins.length === 0 || geneBeadSeq.length === 0}
                                                    onClick={handleEnhancerBinsDensityAnalysis}
                                                >
                                                    Analyze Enhancer Bins
                                                </Button>
                                            </div>
                                        </div>
                                    }
                                    trigger="click"
                                    open={enhancerBinsPopoverOpen}
                                    onOpenChange={(visible) => setEnhancerBinsPopoverOpen(visible)}
                                    placement="bottom"
                                >
                                    <Tooltip
                                        title={<span style={{ color: 'black' }}>Show/hide enhancer density bins</span>}
                                        color='white'
                                    >
                                        <Button
                                            style={{
                                                fontSize: 15,
                                                cursor: "pointer",
                                                backgroundColor: enhancerBinsLoading ? '#f0f0f0' : '#fff'
                                            }}
                                            size='small'
                                            loading={enhancerBinsLoading}
                                            icon={<UnorderedListOutlined />}
                                        />
                                    </Tooltip>
                                </Popover>
                            </div>
                        )}
                        <div ref={colorPickerRef} style={{ height: '24px', display: 'flex', alignItems: 'center', gap: '4px' }}>
                            <ColorPicker
                                size='small'
                                value={selectedSphereList[celllineName]?.[selectedIndex]?.color || '#00BFFF'}
                                disabled={selectedIndex === null}
                                open={colorPickerOpen && selectedIndex !== null}
                                onOpenChange={(open) => {
                                    setColorPickerOpen(open);
                                    // If color picker is closed during heatmap click processing, stop the process
                                    if (!open && isProcessingHeatmapClick) {
                                        setIsProcessingHeatmapClick(false);
                                        setHeatmapClickedBeads([]);
                                        setActiveColorPickerIndex(0);
                                        setClickedHeatmapCoord(null);
                                    }
                                }}
                                presets={presetColors}
                                allowClear
                                panelRender={panel => (
                                    <div className="custom-panel">
                                        <div
                                            style={{
                                                fontSize: 12,
                                                color: 'rgba(0, 0, 0, 0.88)',
                                                lineHeight: '20px',
                                                marginBottom: 8,
                                            }}
                                        >
                                            {isProcessingHeatmapClick ? (
                                                <span>
                                                    Setting colors for <strong>{activeColorPickerIndex === 0 ? 'first' : 'second'}</strong> heatmap bead
                                                    <br />
                                                    Current bead index: <strong>{selectedIndex}</strong>
                                                    <br />
                                                    <em>Press <strong>ESC</strong> to cancel</em>
                                                </span>
                                            ) : (
                                                <span>Change the color of selected bead</span>
                                            )}
                                        </div>
                                        {panel}
                                    </div>
                                )}
                                onChange={(color) => {
                                    handleColorChange(color);

                                    // If we're processing a heatmap click, automatically proceed to next bead
                                    if (isProcessingHeatmapClick && heatmapClickedBeads.length > 0) {
                                        const nextIndex = activeColorPickerIndex + 1;

                                        if (nextIndex < heatmapClickedBeads.length) {
                                            // Move to next bead
                                            setActiveColorPickerIndex(nextIndex);
                                            setSelectedIndex(heatmapClickedBeads[nextIndex]);
                                            // Keep color picker open for the next bead
                                            setTimeout(() => setColorPickerOpen(true), 100);
                                        } else {
                                            // Finished with all beads
                                            setIsProcessingHeatmapClick(false);
                                            setHeatmapClickedBeads([]);
                                            setActiveColorPickerIndex(0);
                                            setColorPickerOpen(false);
                                            setSelectedIndex(null);
                                            setClickedHeatmapCoord(null);
                                        }
                                    }
                                }}
                                onClear={() => {
                                    if (selectedIndex !== null) {
                                        // Get the appropriate default color for this bead
                                        const defaultColor = getDefaultBeadColor(selectedIndex);
                                        // Create a color object that mimics the Ant Design color object
                                        const defaultColorObject = {
                                            toHexString: () => defaultColor
                                        };
                                        handleColorChange(defaultColorObject);

                                        // Handle sequential processing for clear action too
                                        if (isProcessingHeatmapClick && heatmapClickedBeads.length > 0) {
                                            const nextIndex = activeColorPickerIndex + 1;

                                            if (nextIndex < heatmapClickedBeads.length) {
                                                // Move to next bead
                                                setActiveColorPickerIndex(nextIndex);
                                                setSelectedIndex(heatmapClickedBeads[nextIndex]);
                                                // Keep color picker open for the next bead
                                                setTimeout(() => setColorPickerOpen(true), 100);
                                            } else {
                                                // Finished with all beads
                                                setIsProcessingHeatmapClick(false);
                                                setHeatmapClickedBeads([]);
                                                setActiveColorPickerIndex(0);
                                                setColorPickerOpen(false);
                                                setSelectedIndex(null);
                                                setClickedHeatmapCoord(null);
                                            }
                                        }
                                    }
                                }}
                            />
                        </div>
                        <Tooltip
                            title={<span style={{ color: 'black' }}>Clear the bead selections</span>}
                            color='white'
                        >
                            <Button
                                style={{
                                    fontSize: 15,
                                    cursor: "pointer",
                                }}
                                size='small'
                                icon={<ClearOutlined />}
                                onClick={resetSelectedBead}
                            />
                        </Tooltip>
                        <Tooltip
                            title={<span style={{ color: 'black' }}>Restore the original view</span>}
                            color='white'
                        >
                            <Button
                                style={{
                                    fontSize: 15,
                                    cursor: "pointer",
                                }}
                                size='small'
                                icon={<RollbackOutlined />}
                                onClick={resetView}
                            />
                        </Tooltip>
                        <Tooltip
                            title={<span style={{ color: 'black' }}>Download the 3D chromosome image</span>}
                            color='white'
                        >
                            <Dropdown
                                menu={{
                                    items: downloadItems,
                                    onClick: onClickDownloadItem,
                                }}
                                size='small'
                                placement="bottom"
                                popupRender={(menu) => (
                                    <div style={{ backgroundColor: 'white', borderRadius: 4 }}>
                                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'left', gap: 3, padding: '10px 0 0 15px' }}>
                                            <span style={{ userSelect: 'none' }}>Background Color: </span>
                                            <ColorPicker
                                                size="small"
                                                trigger='hover'
                                                value={chromosome3DBackgroundColor}
                                                style={{ marginRight: 15 }}
                                                onChange={(color) => {
                                                    setChromosome3DBackgroundColor(color.toHexString());
                                                }}
                                            />
                                        </div>
                                        {React.cloneElement(menu, { style: { boxShadow: 'none' } })}
                                    </div>
                                )}
                            >
                                <Button
                                    style={{
                                        fontSize: 15,
                                        cursor: "pointer",
                                    }}
                                    size='small'
                                    icon={<DownloadOutlined />}
                                />
                            </Dropdown>
                        </Tooltip>
                        <Tooltip
                            title={<span style={{ color: 'black' }}>Check the simulated Hi-C heatmap</span>}
                            color='white'
                        >
                            <Button
                                style={{
                                    fontSize: 15,
                                    cursor: "pointer",
                                }}
                                size='small'
                                icon={<AreaChartOutlined />}
                                onClick={() => setOpenAvgMatrixModal(true)}
                            />
                            <Modal
                                destroyOnHidden
                                width={"45vw"}
                                styles={modalStyles}
                                open={openAvgMatrixModal}
                                onCancel={() => setOpenAvgMatrixModal(false)}
                                footer={[
                                    <Button key="back" onClick={() => setOpenAvgMatrixModal(false)}>
                                        Close
                                    </Button>
                                ]}
                            >
                                {/* <AvgDistanceHeatmap
                                chromosome3DAvgMatrixData={chromosome3DAvgMatrixData}
                                selectedChromosomeSequence={selectedChromosomeSequence}
                                chromosomefqData={chromosomefqData}
                                chromosomeData={chromosomeData}
                            /> */}
                                <SimulatedFqHeatmap
                                    // chromosomeData={chromosomeData}
                                    celllineName={celllineName}
                                    chromosomeName={chromosomeName}
                                    chromosomefqData={chromosomefqData}
                                    selectedChromosomeSequence={selectedChromosomeSequence}
                                />
                            </Modal>
                        </Tooltip>
                        <Popover
                            trigger="click"
                            open={clusterModalOpen}
                            onOpenChange={setClusterModalOpen}
                            placement="bottomLeft"
                            content={
                                <div style={{ width: 280 }}>
                                    <div style={{ marginBottom: 12 }}>
                                        <span style={{ fontWeight: 500 }}>Number of Clusters: {numClusters}</span>
                                    </div>
                                    <Slider
                                        min={2}
                                        max={10}
                                        value={numClusters}
                                        onChange={setNumClusters}
                                        marks={{ 2: '2', 4: '4', 6: '6', 8: '8', 10: '10' }}
                                    />
                                    <div style={{ marginTop: 16, fontSize: 11, color: '#666' }}>
                                        <p><strong>Solid</strong>: Mean structure | <strong>Dashed</strong>: Outlier</p>
                                    </div>
                                    <div style={{ marginTop: 12, display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
                                        <Button size="small" onClick={() => setClusterModalOpen(false)}>
                                            Cancel
                                        </Button>
                                        <Button
                                            size="small"
                                            type="primary"
                                            loading={clusterSkeletonsLoading}
                                            onClick={() => {
                                                // If same cluster number and data exists, just show it
                                                if (clusterSkeletons && clusterSkeletons.n_clusters === numClusters) {
                                                    setShowClusterSkeletons(true);
                                                    setClusterModalOpen(false);
                                                } else {
                                                    fetchClusterSkeletons();
                                                }
                                            }}
                                        >
                                            {clusterSkeletons ? 'Generate' : 'Generate'}
                                        </Button>
                                    </div>
                                </div>
                            }
                        >
                            <Tooltip
                                title={<span style={{ color: 'black' }}>K-Means Cluster Skeletons</span>}
                                color='white'
                            >
                                <Button
                                    style={{
                                        fontSize: 15,
                                        cursor: "pointer",
                                        backgroundColor: (clusterSkeletons && showClusterSkeletons) ? '#e6f7ff' : '#fff',
                                        borderColor: (clusterSkeletons && showClusterSkeletons) ? '#1890ff' : '#d9d9d9'
                                    }}
                                    size='small'
                                    icon={<ClusterOutlined />}
                                />
                            </Tooltip>
                        </Popover>
                        <Tooltip
                            title={<span style={{ color: 'black' }}>Generate pairwise distances for selected beads</span>}
                            color='white'
                        >
                            <div
                                ref={generateDistanceRef}
                                className={Object.keys(selectedSphereList[celllineName] || {}).length < 2 ? 'button-wrapper-disabled' : ''}
                                onClick={(e) => {
                                    const beadCount = Object.keys(selectedSphereList[celllineName] || {}).length;
                                    if (beadCount < 2) {
                                        e.preventDefault();
                                        e.stopPropagation();
                                        setDrawerOpen(true);
                                    }
                                }}
                                style={{
                                    display: 'inline-block',
                                    cursor: Object.keys(selectedSphereList[celllineName] || {}).length < 2 ? 'pointer' : 'default'
                                }}
                            >
                                <Button
                                    className={`custom-button ${Object.keys(selectedSphereList[celllineName] || {}).length < 2 ? 'disabled' : ''}`}
                                    disabled={Object.keys(selectedSphereList[celllineName] || {}).length < 2}
                                    size='small'
                                    onClick={(e) => {
                                        if (Object.keys(selectedSphereList[celllineName] || {}).length >= 2) {
                                            setShowChromosome3DDistance(true);
                                        } else {
                                            e.preventDefault();
                                            e.stopPropagation();
                                        }
                                    }}>
                                    Generate Distance
                                </Button>
                            </div>
                        </Tooltip>
                    </div>
                </div>
                <div style={{
                    border: "1px solid #ccc",
                    display: "flex",
                    marginTop: 5,
                    backgroundColor: "white",
                    flexDirection: "column",
                    marginLeft: "auto",
                    fontSize: 10,
                    padding: 5,
                    borderRadius: 3,
                    gap: 5,
                    userSelect: 'none',
                    pointerEvents: 'auto',
                    width: 128,
                    boxSizing: 'border-box'
                }}>
                    <div className='colorLegendWrapper'>
                        <div className='colorRect' style={{ backgroundColor: '#00BFFF' }} />
                        <span>Default Beads</span>
                    </div>
                    {/* <div className='colorLegendWrapper'>
                        <div className='colorRect' style={{ backgroundColor: '#FFFFFF'}} />
                        <span>Invalid Beads</span>
                    </div> */}
                    <div className='colorLegendWrapper'>
                        <div className='colorRect' style={{ backgroundColor: '#FFFFFF' }} />
                        <span>Start Bead</span>
                    </div>
                    <div className='colorLegendWrapper'>
                        <div className='colorRect' style={{ backgroundColor: '#000000' }} />
                        <span>End Bead</span>
                    </div>
                    <div className='colorLegendWrapper'>
                        <div className='colorRect' style={{ backgroundColor: '#E25822' }} />
                        <span>Selected Region</span>
                    </div>
                    <div className='colorLegendWrapper'>
                        <div className='colorRect' style={{ backgroundColor: '#FFD700' }} />
                        <span>Gene Region</span>
                    </div>
                    <div className='colorLegendWrapper'>
                        <div className='colorRect' style={{ backgroundColor: '#D8A865' }} />
                        <span>Enhancer Beads</span>
                    </div>
                    <div className='colorLegendWrapper'>
                        <div className='colorRect' style={{ backgroundColor: '#9B59B6' }} />
                        <span>Enhancer Density</span>
                    </div>
                    <div className='colorLegendWrapper'>
                        <div className='colorRect' style={{ backgroundColor: '#9B59B6' }} />
                        <span>Enhancer Bins</span>
                    </div>
                </div>
                {/* Ring K-value Color Legend */}
                <div style={{
                    border: "1px solid #ccc",
                    display: "flex",
                    marginTop: 5,
                    backgroundColor: "white",
                    flexDirection: "row",
                    marginLeft: "auto",
                    fontSize: 10,
                    padding: 5,
                    borderRadius: 3,
                    gap: 8,
                    userSelect: 'none',
                    pointerEvents: 'auto',
                    alignItems: 'center',
                    justifyContent: 'space-evenly',
                    width: 128,
                    boxSizing: 'border-box'
                }}>
                    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2 }}>
                        <div style={{ backgroundColor: '#FFFFFF', border: '1px solid #ccc', width: 12, height: 12 }} />
                        <span>1</span>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2 }}>
                        <div style={{ backgroundColor: '#FFD700', width: 12, height: 12 }} />
                        <span>2</span>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2 }}>
                        <div style={{ backgroundColor: '#9B59B6', width: 12, height: 12 }} />
                        <span>3</span>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2 }}>
                        <div style={{ backgroundColor: '#000000', width: 12, height: 12 }} />
                        <span>4</span>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2 }}>
                        <div style={{ backgroundColor: '#FF0000', width: 12, height: 12 }} />
                        <span>5</span>
                    </div>
                </div>
                {/* Beads hover on information */}
                {showBeadInfo && (
                    <div className={`beadInfoContainer ${showBeadInfo ? 'show' : 'hide'}`} style={{ userSelect: 'none', pointerEvents: 'auto' }}>
                        <div className='beadInfoText'>Chromosome: {beadInfo.chr}</div>
                        {beadInfo.pairedBeadIndex !== null && beadInfo.pairedBeadIndex !== beadInfo.beadIndex ? (
                            <>
                                <div className='beadInfoText'>Bead 1 Index: {beadInfo.beadIndex}</div>
                                <div className='beadInfoText'>Bead 1 Start: {formatNumber(beadInfo.seq_start)}</div>
                                <div className='beadInfoText'>Bead 1 End: {formatNumber(beadInfo.seq_end)}</div>
                                <br></br>
                                <div className='beadInfoText'>Bead 2 Index: {beadInfo.pairedBeadIndex}</div>
                                <div className='beadInfoText'>Bead 2 Start: {formatNumber(newStart + beadInfo.pairedBeadIndex * step)}</div>
                                <div className='beadInfoText'>Bead 2 End: {formatNumber(newStart + beadInfo.pairedBeadIndex * step + step)}</div>
                            </>
                        ) : (
                            <>
                                <div className='beadInfoText'>Bead Index: {beadInfo.beadIndex}</div>
                                <div className='beadInfoText'>Start: {formatNumber(beadInfo.seq_start)}</div>
                                <div className='beadInfoText'>End: {formatNumber(beadInfo.seq_end)}</div>
                            </>
                        )}
                    </div>
                )}
            </div>

            {/* Main content area with optional cluster panel */}
            <div style={{ height: '100%', display: 'flex', flexDirection: 'row' }}>
                {/* Cluster Skeletons Panel - Left Side (independent of distance view) */}
                {showClusterSkeletons && clusterSkeletons && clusterSkeletons.clusters && clusterSkeletons.clusters.length > 0 && (
                    <div style={{
                        width: 200,
                        height: '100%',
                        display: 'flex',
                        flexDirection: 'column',
                        backgroundColor: '#1a1a2e',
                        borderRight: '2px solid #333',
                        overflow: 'hidden',
                        flexShrink: 0,
                        position: 'relative'
                    }}>
                        {/* Close button */}
                        <Button
                            size="small"
                            type="text"
                            style={{ 
                                position: 'absolute',
                                top: 4,
                                right: 4,
                                zIndex: 20,
                                color: '#fff', 
                                padding: 2, 
                                backgroundColor: 'rgba(0,0,0,0.5)', 
                                borderRadius: 3 
                            }}
                            onClick={() => setShowClusterSkeletons(false)}
                        >×</Button>
                        {/* Cluster views - evenly distributed height */}
                        {clusterSkeletons.clusters.map((cluster, idx) => {
                            const colors = ['#3498DB', '#E74C3C', '#2ECC71', '#F1C40F', '#9B59B6', '#1ABC9C', '#E67E22', '#34495E', '#16A085', '#C0392B'];
                            return (
                                <div
                                    key={`cluster-view-${idx}`}
                                    style={{
                                        flex: 1,
                                        borderBottom: idx < clusterSkeletons.clusters.length - 1 ? '1px solid #333' : 'none',
                                        position: 'relative',
                                        minHeight: 0
                                    }}
                                >
                                    <div style={{
                                        position: 'absolute',
                                        top: 4,
                                        left: 8,
                                        zIndex: 10,
                                        fontSize: 10,
                                        color: colors[idx % colors.length],
                                        fontWeight: 'bold',
                                        backgroundColor: 'rgba(0,0,0,0.7)',
                                        padding: '2px 6px',
                                        borderRadius: 3
                                    }}>
                                        Cluster {cluster.cluster_id}
                                    </div>
                                    <Canvas
                                        camera={{ position: [0, 0, 150], fov: 60 }}
                                        style={{ width: '100%', height: '100%', backgroundColor: '#1a1a2e' }}
                                    >
                                        <ClusterSkeletonView
                                            clusterData={cluster}
                                            clusterIndex={idx}
                                            externalRotation={clusterSkeletonRotation}
                                            onRotationChange={handleClusterRotationChange}
                                        />
                                    </Canvas>
                                </div>
                            );
                        })}
                    </div>
                )}

                {/* Main content - either with distance heatmap or without */}
                {showChromosome3DDistance ? (
                <Splitter layout="vertical" style={{ height: '100%', flex: 1, minWidth: 0 }}>
                    <Splitter.Panel defaultSize="65%" min="45%" max="70%">
                        <div style={{ width: '100%', height: '100%', position: 'relative', overflow: 'hidden' }}>
                            {/* CurrentChainDistanceHeatmap positioned relative to the canvas panel */}
                            {(chromosomeCurrentSampleDistanceVector?.length ?? 0) > 0 && (
                                <div style={{ width: 200, aspectRatio: "1", position: 'absolute', bottom: 10, right: 10, zIndex: 10 }}>
                                    <CurrentChainDistanceHeatmap
                                        chromosomeCurrentSampleDistanceVector={chromosomeCurrentSampleDistanceVector}
                                        onHeatmapHover={handleHeatmapHover}
                                        onHeatmapClick={handleHeatmapClick}
                                        hoveredHeatmapCoord={hoveredHeatmapCoord}
                                        clickedHeatmapCoord={clickedHeatmapCoord}
                                    />
                                </div>
                            )}
                            <div ref={canvasContainerRef} style={{ width: '100%', height: '100%' }}>
                                <Canvas
                                    shadows
                                    ref={canvasRef}
                                    camera={{ position: [0, 0, 230], fov: 75, onUpdate: self => self.updateProjectionMatrix() }}
                                    style={{ width: '100%', height: '100%', backgroundColor: '#333' }}
                                    onCreated={({ gl, scene, camera }) => {
                                        rendererRef.current = { gl, scene, camera };
                                    }}
                                    gl={{
                                        antialias: true,
                                        powerPreference: "high-performance",
                                        toneMapping: THREE.ACESFilmicToneMapping,
                                        colorSpace: THREE.SRGBColorSpace
                                    }}
                                >
                                    <OrbitControls
                                        ref={controlsRef}
                                        enableZoom={true}
                                        enableRotate={true}
                                        enablePan={true}
                                        onChange={() => {
                                            if (controlsRef.current) {
                                                const euler = new THREE.Euler().setFromQuaternion(controlsRef.current.object.quaternion);
                                                setCameraRotation([euler.x, euler.y, euler.z]);
                                            }
                                        }}
                                    />
                                    <ambientLight intensity={1} />
                                    <directionalLight
                                        position={[10, 20, 10]}
                                        intensity={3}
                                        castShadow
                                    />
                                    <spotLight
                                        position={[30, 50, 50]}
                                        angle={0.3}
                                        penumbra={1}
                                        intensity={3}
                                        castShadow
                                    />
                                    {coordinates.map((coord, index) => {
                                        const isFirst = index === 0;
                                        const isLast = index === coordinates.length - 1;
                                        // const isValid = processedChromosomeData[index].isValid;
                                        const isGeneBead = processedChromosomeData[index].isGeneBead;
                                        const orientation = processedChromosomeData[index].orientation;

                                        const isGeneStart = orientation === "plus"
                                            ? geneBeadSeq[0] === processedChromosomeData[index].marker
                                            : geneBeadSeq[geneBeadSeq.length - 1] === processedChromosomeData[index].marker;

                                        // Gene beads shows control
                                        const geneBeadRender =
                                            geneBeadSeq.length > 0 && isFullGeneVisible
                                                ? isGeneBead
                                                : isGeneStart;

                                        // first bead: white, last bead: black
                                        const originalColor = isFirst ? '#FFFFFF' : isLast ? '#000000' : null;

                                        // const blendIfInvalid = (baseColor) => blendColors(baseColor, '#FFFFFF');

                                        // const geneBeadColor = isValid
                                        //     ? '#FFD700' // gold
                                        //     : isFirst
                                        //         ? blendIfInvalid('#00FF00') // mix green and white
                                        //         : isLast
                                        //             ? blendIfInvalid('#0000FF') // mix blue and white
                                        //             : blendIfInvalid('#FFD700'); // mix gold and white

                                        // Determine the appropriate color with proper priority:
                                        // 1. Custom user color (highest priority)
                                        // 2. Hover/selected state
                                        // 3. Gene bead default color
                                        // 4. Regular bead colors (first/last/default)

                                        // Check if this bead is highlighted from heatmap hover
                                        const isHighlightedFromHeatmap = hoveredBeadsFromHeatmap.includes(index);

                                        // Check if this bead is an enhancer bead
                                        const isEnhancerBead = enhancerBeadIndices.includes(index);
                                        // Check if this bead is an enhancer bins density bead
                                        const isEnhancerBinsBead = enhancerBinsDensityBeadIndices.includes(index);

                                        let validColor;
                                        if (selectedSphereList[celllineName]?.[index]?.color) {
                                            // User has set a custom color - use it
                                            validColor = selectedSphereList[celllineName][index].color;
                                        } else if (hoveredIndex === index || selectedIndex === index || isHighlightedFromHeatmap) {
                                            // No custom color but hovering/selected or highlighted from heatmap - use hover color
                                            validColor = '#E25822';
                                        } else if (isEnhancerBead) {
                                            // Enhancer bead - use Jupiter orange as base color
                                            validColor = '#D8A865';
                                        } else if (isEnhancerBinsBead) {
                                            // Enhancer bins density bead - use a distinct purple color
                                            validColor = '#9B59B6';
                                        } else if (geneBeadRender) {
                                            // No custom color, not hovering, but is gene bead - use gene color
                                            validColor = '#FFD700';
                                        } else if (isFirst) {
                                            // Regular first bead
                                            validColor = '#FFFFFF';
                                        } else if (isLast) {
                                            // Regular last bead
                                            validColor = '#000000';
                                        } else {
                                            // Regular bead (enhancer beads will also use this and have stripes added)
                                            validColor = '#00BFFF';
                                        }

                                        const beadMarker = processedChromosomeData[index].marker;
                                        const isInInputRange =
                                            inputPositions.start !== null &&
                                            inputPositions.end !== null &&
                                            beadMarker >= inputPositions.start &&
                                            beadMarker <= inputPositions.end;
                                        // const currentColor = geneBeadRender
                                        //     ? geneBeadColor
                                        //     : isValid
                                        //         ? validColor
                                        //         : isFirst
                                        //             ? blendIfInvalid('#00FF00') // invalid start bead mix green and white
                                        //             : isLast
                                        //                 ? blendIfInvalid('#0000FF') // invalid end bead mix blue and white
                                        //                 : '#FFFFFF';  // default invalid bead color

                                        const currentColor = isInInputRange ? '#E25822' : validColor;

                                        // Calculate sphere radius based on hover state
                                        const baseRadius = 2.8;
                                        const enlargedRadius = baseRadius * 1.5;
                                        let currentRadius = (hoveredIndex === index || selectedIndex === index || isHighlightedFromHeatmap)
                                            ? enlargedRadius
                                            : baseRadius;
                                        
                                        // Make non-enhancer/non-promoter beads extremely small during analysis (but keep first and last beads visible)
                                        if (isPromoterAnalysisActive && showAnalysisResult && !isEnhancerBead && !isEnhancerBinsBead && !geneBeadRender && !isFirst && !isLast) {
                                            currentRadius = 0.05; // Almost invisible size
                                        }

                                        return (
                                            <group
                                                key={index}
                                                position={coord}
                                                onPointerOver={(e) => {
                                                    e.stopPropagation();
                                                    if (hoveredIndex !== index) {
                                                        setBeadInfo({ chr: processedChromosomeData[index].chrid, seq_start: newStart + index * step, seq_end: newStart + index * step + step, beadIndex: index, pairedBeadIndex: null });
                                                        setShowBeadInfo(true);
                                                        setHoveredIndex(index);
                                                        handle3DBeadHover(index);
                                                    }
                                                }}
                                                onPointerOut={(e) => {
                                                    e.stopPropagation();
                                                    if (hoveredIndex === index) {
                                                        setShowBeadInfo(false);
                                                        setHoveredIndex(null);
                                                        handle3DBeadHover(null);
                                                    }
                                                }}
                                                onClick={(e) => {
                                                    e.stopPropagation();
                                                    // If clicking the same bead, cancel selection; otherwise select the new bead
                                                    if (selectedIndex === index) {
                                                        handleResetSelect(index);
                                                    } else {
                                                        setSelectedIndex(index);
                                                        // Automatically open the ColorPicker after a short delay
                                                        setTimeout(() => {
                                                            openColorPicker();
                                                        }, 100);
                                                    }
                                                }}
                                            >
                                                {/* Sphere Mesh */}
                                                <mesh>
                                                    <sphereGeometry args={[currentRadius, 32, 32]} />
                                                    <meshStandardMaterial
                                                        receiveShadow
                                                        castShadow
                                                        color={currentColor}
                                                        metalness={0.3}
                                                        roughness={0.1}
                                                        emissiveIntensity={0.3}
                                                        transparent={isPromoterAnalysisActive && showAnalysisResult && !isEnhancerBead && !isEnhancerBinsBead && !geneBeadRender}
                                                        opacity={isPromoterAnalysisActive && showAnalysisResult && !isEnhancerBead && !isEnhancerBinsBead && !geneBeadRender ? 0.01 : 1.0}
                                                    />
                                                </mesh>
                                                
                                                {/* Enhancer Stripes - display parallel horizontal stripes based on enrichment data */}
                                                {showAnalysisResult && beadEnrichmentData[index] && beadEnrichmentData[index] > 0 && (
                                                    <>
                                                        {(() => {
                                                            const totalStripes = Math.min(beadEnrichmentData[index], 5);
                                                            // Calculate symmetric positions around center (y=0)
                                                            let yPositions = [];
                                                            const maxRange = 1.4; // Use 1.4 units for full coverage
                                                            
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
                                                            
                                                            return yPositions.map((yOffset, idx) => {
                                                                const stripeY = yOffset * currentRadius;
                                                                const stripeRadius = Math.sqrt(currentRadius * currentRadius - stripeY * stripeY) * 1.02;
                                                                return (
                                                                    <mesh key={`stripe-${idx}`} position={[0, stripeY, 0]} rotation={[Math.PI / 2, 0, 0]}>
                                                                        <torusGeometry args={[stripeRadius, currentRadius * 0.12, 8, 32]} />
                                                                        <meshStandardMaterial
                                                                            color="#FFFFFF"
                                                                            emissive="#FFFFFF"
                                                                            emissiveIntensity={0.8}
                                                                            metalness={0.6}
                                                                            roughness={0.2}
                                                                            transparent
                                                                            opacity={0.9}
                                                                        />
                                                                    </mesh>
                                                                );
                                                            });
                                                        })()}
                                                    </>
                                                )}
                                                
                                                {/* Single Ring - display around bead with color based on k value */}
                                                {showAnalysisResult && beadPercentageData[index] && beadPercentageData[index] > 0 && (
                                                    (() => {
                                                        const kValue = Math.min(beadPercentageData[index], 5);
                                                        const kColorMap = {
                                                            1: '#FFFFFF', // white
                                                            2: '#FFD700', // yellow
                                                            3: '#9B59B6', // purple
                                                            4: '#000000', // black
                                                            5: '#FF0000'  // red
                                                        };
                                                        const ringColor = kColorMap[kValue] || '#FFD700';
                                                        const ringRadius = currentRadius + currentRadius * 0.8;
                                                        const tubeRadius = currentRadius * 0.05;
                                                        
                                                        return (
                                                            <mesh key={`ring-k-${kValue}`} rotation={[Math.PI / 2, Math.PI / 8, Math.PI / 12]}>
                                                                <torusGeometry args={[ringRadius, tubeRadius, 16, 32]} />
                                                                <meshStandardMaterial
                                                                    color={ringColor}
                                                                    emissive={ringColor}
                                                                    emissiveIntensity={0.6}
                                                                    metalness={0.5}
                                                                    roughness={0.3}
                                                                    transparent
                                                                    opacity={0.9}
                                                                />
                                                            </mesh>
                                                        );
                                                    })()
                                                )}
                                                
                                                {/* Bead Index Label - shown when hovered from heatmap */}
                                                {isHighlightedFromHeatmap && (
                                                    <BeadIndexLabel
                                                        beadIndex={index}
                                                        position={[currentRadius + 8, currentRadius + 8, 0]}
                                                    />
                                                )}
                                                {/* Outline Mesh */}
                                                {/* <mesh>
                                                <sphereGeometry args={[3, 32, 32]} />
                                                <meshBasicMaterial color="white" side={THREE.BackSide} />
                                            </mesh> */}
                                            </group>
                                        );
                                    })}
                                    
                                    {/* Visual connections for close enhancer-promoter pairs */}
                                    {closeEnhancerPromoterPairs.map((pair, pairIdx) => {
                                        const enhancerCoord = coordinates[pair.enhancerIdx];
                                        const promoterCoord = coordinates[pair.promoterIdx];
                                        
                                        if (!enhancerCoord || !promoterCoord) return null;
                                        
                                        // Calculate midpoint and direction for the tube
                                        const start = new THREE.Vector3(enhancerCoord.x, enhancerCoord.y, enhancerCoord.z);
                                        const end = new THREE.Vector3(promoterCoord.x, promoterCoord.y, promoterCoord.z);
                                        const direction = new THREE.Vector3().subVectors(end, start);
                                        const length = direction.length();
                                        const midpoint = new THREE.Vector3().addVectors(start, end).multiplyScalar(0.5);
                                        
                                        // Create rotation quaternion
                                        const axis = new THREE.Vector3(0, 1, 0);
                                        const quaternion = new THREE.Quaternion().setFromUnitVectors(axis, direction.normalize());
                                        
                                        return (
                                            <group key={`connection-${pairIdx}`}>
                                                {/* Tube connecting enhancer to promoter */}
                                                <mesh position={midpoint} quaternion={quaternion}>
                                                    <cylinderGeometry args={[0.3, 0.3, length, 8]} />
                                                    <meshStandardMaterial
                                                        color="#8B6914"
                                                        emissive="#8B6914"
                                                        emissiveIntensity={0.6}
                                                        transparent
                                                        opacity={0.7}
                                                    />
                                                </mesh>
                                            </group>
                                        );
                                    })}
                                    
                                    {/* Ring connections for enhancer groups with multiple beads (only when showing analysis result) */}
                                    {showAnalysisResult && enhancerGroups.map((group, groupIdx) => {
                                        // Get 3D coordinates for all beads in this group
                                        const points = group.beadIndices.map(beadIdx => {
                                            const coord = coordinates[beadIdx];
                                            if (!coord) return null;
                                            // coordinates are already THREE.Vector3, clone them
                                            return coord.clone();
                                        }).filter(p => p !== null);
                                        
                                        // Need at least 2 points to create a ring
                                        if (points.length < 2) return null;
                                        
                                        // For 2 points, we need to add intermediate points to make a proper loop
                                        let curvePoints = points;
                                        if (points.length === 2) {
                                            // Create a loop by adding offset points
                                            const p1 = points[0];
                                            const p2 = points[1];
                                            const mid = new THREE.Vector3().addVectors(p1, p2).multiplyScalar(0.5);
                                            const dir = new THREE.Vector3().subVectors(p2, p1).normalize();
                                            // Create perpendicular offset
                                            const perp = new THREE.Vector3(-dir.y, dir.x, dir.z).normalize().multiplyScalar(5);
                                            const offset1 = mid.clone().add(perp);
                                            const offset2 = mid.clone().sub(perp);
                                            curvePoints = [p1, offset1, p2, offset2];
                                        }
                                        
                                        // Create a closed curve that passes through all bead centers
                                        const curve = new THREE.CatmullRomCurve3(curvePoints, true, 'catmullrom', 0.5);
                                        
                                        // Generate tube geometry from the curve
                                        const tubeGeometry = new THREE.TubeGeometry(curve, curvePoints.length * 16, 0.3, 8, true);
                                        
                                        // Determine opacity based on hover state
                                        const isHovered = hoveredRing?.type === 'enhancer' && hoveredRing?.index === groupIdx;
                                        const opacity = hoveredRing && !isHovered ? 0.05 : 0.9;
                                        const emissiveIntensity = isHovered ? 1.2 : 0.8;
                                        
                                        return (
                                            <group key={`enhancer-ring-${groupIdx}`}>
                                                <mesh 
                                                    geometry={tubeGeometry}
                                                    onPointerOver={() => setHoveredRing({ type: 'enhancer', index: groupIdx })}
                                                    onPointerOut={() => setHoveredRing(null)}
                                                >
                                                    <meshStandardMaterial
                                                        color="#FF6B9D"
                                                        emissive="#FF6B9D"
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
                                    
                                    {/* Rings for significant combinations from API */}
                                    {showAnalysisResult && significantCombinations.map((combination, combIdx) => {
                                        const beadIds = combination.bead_ids;
                                        
                                        // Need at least 2 beads to form a ring
                                        if (!beadIds || beadIds.length < 2) return null;
                                        
                                        // Get 3D coordinates for all beads in this combination
                                        const points = beadIds.map(beadIdx => {
                                            const coord = coordinates[beadIdx];
                                            if (!coord) return null;
                                            return coord.clone();
                                        }).filter(p => p !== null);
                                        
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
                                        
                                        const curve = new THREE.CatmullRomCurve3(curvePoints, true, 'catmullrom', 0.5);
                                        const tubeGeometry = new THREE.TubeGeometry(curve, curvePoints.length * 20, 0.3, 8, true);
                                        
                                        // Use different colors for different combinations
                                        const colors = ['#FF6B9D', '#00FF88', '#FFD700', '#00BFFF', '#FF4500', '#9370DB'];
                                        const color = colors[combIdx % colors.length];
                                        
                                        // Determine opacity based on hover state
                                        const isHovered = hoveredRing?.type === 'combination' && hoveredRing?.index === combIdx;
                                        const opacity = hoveredRing && !isHovered ? 0.2 : 0.9;
                                        const emissiveIntensity = isHovered ? 1.2 : 0.8;
                                        
                                        return (
                                            <group key={`significant-combination-ring-${combIdx}`}>
                                                <mesh 
                                                    geometry={tubeGeometry}
                                                    onPointerOver={() => setHoveredRing({ type: 'combination', index: combIdx })}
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
                                </Canvas>
                                </div>

                            {/* XYZ Axis Indicator - now positioned relative to the canvas container */}
                            <div style={{
                                position: 'absolute',
                                bottom: 20,
                                left: 20,
                                width: 120,
                                height: 120,
                                zIndex: 10
                            }}>
                                <Canvas
                                    camera={{ position: [0, 0, 50], fov: 75 }}
                                    style={{ width: '100%', height: '100%' }}
                                    gl={{ alpha: true }}
                                >
                                    <ambientLight intensity={0.8} />
                                    <directionalLight position={[5, 5, 5]} intensity={1} />
                                    <AxisIndicator cameraRotation={cameraRotation} />
                                </Canvas>
                            </div>
                        </div>
                    </Splitter.Panel>
                    <Splitter.Panel defaultSize="35%" min="35%" max="70%">
                        <Chromosome3DDistance
                            celllineName={celllineName}
                            chromosomeName={chromosomeName}
                            currentChromosomeSequence={currentChromosomeSequence}
                            setShowChromosome3DDistance={setShowChromosome3DDistance}
                            selectedSphereList={selectedSphereList}
                            distributionData={distributionData}
                            setDistributionData={setDistributionData}
                            isExampleMode={isExampleMode}
                        />
                    </Splitter.Panel>
                </Splitter>
            ) : (
                <div style={{ flex: 1, height: '100%', position: 'relative', minWidth: 0, overflow: 'hidden' }}>
                    <div ref={canvasContainerRef} style={{ width: '100%', height: '100%' }}>
                        <Canvas
                            shadows
                            ref={canvasRef}
                            camera={{ position: [0, 0, 230], fov: 75, onUpdate: self => self.updateProjectionMatrix() }}
                            style={{ width: '100%', height: '100%', backgroundColor: '#333' }}
                            onCreated={({ gl, scene, camera }) => {
                                rendererRef.current = { gl, scene, camera };
                            }}
                            gl={{
                                antialias: true,
                                powerPreference: "high-performance",
                                toneMapping: THREE.ACESFilmicToneMapping,
                                colorSpace: THREE.SRGBColorSpace
                            }}
                        >
                            <OrbitControls
                                ref={controlsRef}
                                enableZoom={true}
                                enableRotate={true}
                                enablePan={true}
                                onChange={() => {
                                    if (controlsRef.current) {
                                        const euler = new THREE.Euler().setFromQuaternion(controlsRef.current.object.quaternion);
                                        setCameraRotation([euler.x, euler.y, euler.z]);
                                    }
                                }}
                            />
                            <ambientLight intensity={1} />
                            <directionalLight
                                position={[10, 20, 10]}
                                intensity={3}
                                castShadow
                            />
                            <spotLight
                                position={[30, 50, 50]}
                                angle={0.3}
                                penumbra={1}
                                intensity={3}
                                castShadow
                            />
                            {coordinates.map((coord, index) => {
                                const isFirst = index === 0;
                                const isLast = index === coordinates.length - 1;
                                // const isValid = processedChromosomeData[index].isValid;
                                const isGeneBead = processedChromosomeData[index].isGeneBead;
                                const orientation = processedChromosomeData[index].orientation;

                                const isGeneStart = orientation === "plus"
                                    ? geneBeadSeq[0] === processedChromosomeData[index].marker
                                    : geneBeadSeq[geneBeadSeq.length - 1] === processedChromosomeData[index].marker;

                                // Gene beads shows control
                                const geneBeadRender =
                                    geneBeadSeq.length > 0 && isFullGeneVisible
                                        ? isGeneBead
                                        : isGeneStart;

                                // first bead: white, last bead: black
                                const originalColor = isFirst ? '#FFFFFF' : isLast ? '#000000' : null;

                                // const blendIfInvalid = (baseColor) => blendColors(baseColor, '#FFFFFF');

                                // const geneBeadColor = isValid
                                //     ? '#FFD700' // gold
                                //     : isFirst
                                //         ? blendIfInvalid('#00FF00') // mix green and white
                                //         : isLast
                                //             ? blendIfInvalid('#0000FF') // mix blue and white
                                //             : blendIfInvalid('#FFD700'); // mix gold and white

                                // Determine the appropriate color with proper priority:
                                // 1. Custom user color (highest priority)
                                // 2. Hover/selected state
                                // 3. Gene bead default color
                                // 4. Regular bead colors (first/last/default)

                                // Check if this bead is highlighted from heatmap hover
                                const isHighlightedFromHeatmap = hoveredBeadsFromHeatmap.includes(index);

                                // Check if this bead is an enhancer bead
                                const isEnhancerBead = enhancerBeadIndices.includes(index);
                                // Check if this bead is an enhancer bins density bead
                                const isEnhancerBinsBead = enhancerBinsDensityBeadIndices.includes(index);

                                let validColor;
                                if (selectedSphereList[celllineName]?.[index]?.color) {
                                    // User has set a custom color - use it
                                    validColor = selectedSphereList[celllineName][index].color;
                                } else if (hoveredIndex === index || selectedIndex === index || isHighlightedFromHeatmap) {
                                    // No custom color but hovering/selected or highlighted from heatmap - use hover color
                                    validColor = '#E25822';
                                } else if (isEnhancerBead) {
                                    // Enhancer bead - use Jupiter orange as base color
                                    validColor = '#D8A865';
                                } else if (isEnhancerBinsBead) {
                                    // Enhancer bins density bead - use a distinct purple color
                                    validColor = '#9B59B6';
                                } else if (geneBeadRender) {
                                    // No custom color, not hovering, but is gene bead - use gene color
                                    validColor = '#FFD700';
                                } else if (isFirst) {
                                    // Regular first bead
                                    validColor = '#FFFFFF';
                                } else if (isLast) {
                                    // Regular last bead
                                    validColor = '#000000';
                                } else {
                                    // Regular bead (enhancer beads will also use this and have stripes added)
                                    validColor = '#00BFFF';
                                }

                                const beadMarker = processedChromosomeData[index].marker;
                                const isInInputRange =
                                    inputPositions.start !== null &&
                                    inputPositions.end !== null &&
                                    beadMarker >= inputPositions.start &&
                                    beadMarker <= inputPositions.end;
                                // const currentColor = geneBeadRender
                                //     ? geneBeadColor
                                //     : isValid
                                //         ? validColor
                                //         : isFirst
                                //             ? blendIfInvalid('#00FF00') // invalid start bead mix green and white
                                //             : isLast
                                //                 ? blendIfInvalid('#0000FF') // invalid end bead mix blue and white
                                //                 : '#FFFFFF';  // default invalid bead color

                                const currentColor = isInInputRange ? '#E25822' : validColor;

                                // Calculate sphere radius based on hover state
                                const baseRadius = 2.8;
                                const enlargedRadius = baseRadius * 1.5;
                                let currentRadius = (hoveredIndex === index || selectedIndex === index || isHighlightedFromHeatmap)
                                    ? enlargedRadius
                                    : baseRadius;
                                
                                // Make non-enhancer/non-promoter beads extremely small during analysis (but keep first and last beads visible)
                                if (isPromoterAnalysisActive && showAnalysisResult && !isEnhancerBead && !isEnhancerBinsBead && !geneBeadRender && !isFirst && !isLast) {
                                    currentRadius = 0.2;
                                }

                                return (
                                    <group
                                        key={index}
                                        position={coord}
                                        onPointerOver={(e) => {
                                            e.stopPropagation();
                                            if (hoveredIndex !== index) {
                                                setBeadInfo({ chr: processedChromosomeData[index].chrid, seq_start: newStart + index * step, seq_end: newStart + index * step + step, beadIndex: index, pairedBeadIndex: null });
                                                setShowBeadInfo(true);
                                                setHoveredIndex(index);
                                                handle3DBeadHover(index);
                                            }
                                        }}
                                        onPointerOut={(e) => {
                                            e.stopPropagation();
                                            if (hoveredIndex === index) {
                                                setShowBeadInfo(false);
                                                setHoveredIndex(null);
                                                handle3DBeadHover(null);
                                            }
                                        }}
                                        onClick={(e) => {
                                            e.stopPropagation();
                                            // If clicking the same bead, cancel selection; otherwise select the new bead
                                            if (selectedIndex === index) {
                                                handleResetSelect(index);
                                            } else {
                                                setSelectedIndex(index);
                                                // Automatically open the ColorPicker after a short delay
                                                setTimeout(() => {
                                                    openColorPicker();
                                                }, 100);
                                            }
                                        }}
                                    >
                                        {/* Sphere Mesh */}
                                        <mesh>
                                            <sphereGeometry args={[currentRadius, 32, 32]} />
                                            <meshStandardMaterial
                                                receiveShadow
                                                castShadow
                                                color={currentColor}
                                                metalness={0.3}
                                                roughness={0.1}
                                                emissiveIntensity={0.3}
                                                transparent={isPromoterAnalysisActive && showAnalysisResult && !isEnhancerBead && !isEnhancerBinsBead && !geneBeadRender}
                                                opacity={isPromoterAnalysisActive && showAnalysisResult && !isEnhancerBead && !isEnhancerBinsBead && !geneBeadRender ? 0.01 : 1.0}
                                            />
                                        </mesh>
                                        
                                        {/* Enhancer Stripes - display parallel horizontal stripes based on enrichment data */}
                                        {showAnalysisResult && beadEnrichmentData[index] && beadEnrichmentData[index] > 0 && (
                                            <>
                                                {(() => {
                                                    const totalStripes = Math.min(beadEnrichmentData[index], 5);
                                                    // Calculate symmetric positions around center (y=0)
                                                    let yPositions = [];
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
                                                    
                                                    return yPositions.map((yOffset, idx) => {
                                                        const stripeY = yOffset * currentRadius;
                                                        const stripeHeight = currentRadius * 0.15; // tape width
                                                        const thetaStart = Math.acos((stripeY + stripeHeight / 2) / currentRadius);
                                                        const thetaLength = Math.acos((stripeY - stripeHeight / 2) / currentRadius) - thetaStart;
                                                        return (
                                                            <mesh key={`stripe-${idx}`}>
                                                            <sphereGeometry
                                                                args={[
                                                                currentRadius * 1.001,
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
                                                    });
                                                })()}
                                            </>
                                        )}
                                        
                                        {/* Single Ring - display around bead with color based on k value */}
                                        {showAnalysisResult && beadPercentageData[index] && beadPercentageData[index] > 0 && (
                                            (() => {
                                                const kValue = Math.min(beadPercentageData[index], 5);
                                                const kColorMap = {
                                                    1: '#FFFFFF', // white
                                                    2: '#FFD700', // yellow
                                                    3: '#9B59B6', // purple
                                                    4: '#000000', // black
                                                    5: '#FF0000'  // red
                                                };
                                                const ringColor = kColorMap[kValue] || '#FFD700';
                                                const ringRadius = currentRadius + currentRadius * 0.8;
                                                const tubeRadius = currentRadius * 0.05;
                                                
                                                return (
                                                    <mesh key={`ring-k-${kValue}`} rotation={[Math.PI / 2, Math.PI / 8, Math.PI / 12]}>
                                                        <torusGeometry args={[ringRadius, tubeRadius, 16, 32]} />
                                                        <meshStandardMaterial
                                                            color={ringColor}
                                                            emissive={ringColor}
                                                            emissiveIntensity={0.6}
                                                            metalness={0.5}
                                                            roughness={0.3}
                                                            transparent
                                                            opacity={0.9}
                                                        />
                                                    </mesh>
                                                );
                                            })()
                                        )}
                                        
                                        {/* Bead Index Label - shown when hovered from heatmap */}
                                        {isHighlightedFromHeatmap && (
                                            <BeadIndexLabel
                                                beadIndex={index}
                                                position={[currentRadius + 8, currentRadius + 8, 0]}
                                            />
                                        )}
                                        {/* Outline Mesh */}
                                        {/* <mesh>
                                        <sphereGeometry args={[3, 32, 32]} />
                                        <meshBasicMaterial color="white" side={THREE.BackSide} />
                                    </mesh> */}
                                    </group>
                                );
                            })}
                            
                            {/* Visual connections for close enhancer-promoter pairs */}
                            {closeEnhancerPromoterPairs.map((pair, pairIdx) => {
                                const enhancerCoord = coordinates[pair.enhancerIdx];
                                const promoterCoord = coordinates[pair.promoterIdx];
                                
                                if (!enhancerCoord || !promoterCoord) return null;
                                
                                // Calculate midpoint and direction for the tube
                                const start = new THREE.Vector3(enhancerCoord.x, enhancerCoord.y, enhancerCoord.z);
                                const end = new THREE.Vector3(promoterCoord.x, promoterCoord.y, promoterCoord.z);
                                const direction = new THREE.Vector3().subVectors(end, start);
                                const length = direction.length();
                                const midpoint = new THREE.Vector3().addVectors(start, end).multiplyScalar(0.5);
                                
                                // Create rotation quaternion
                                const axis = new THREE.Vector3(0, 1, 0);
                                const quaternion = new THREE.Quaternion().setFromUnitVectors(axis, direction.normalize());
                                
                                return (
                                    <group key={`connection-${pairIdx}`}>
                                        {/* Tube connecting enhancer to promoter */}
                                        <mesh position={midpoint} quaternion={quaternion}>
                                            <cylinderGeometry args={[0.3, 0.3, length, 8]} />
                                            <meshStandardMaterial
                                                color="#8B6914"
                                                emissive="#8B6914"
                                                emissiveIntensity={0.6}
                                                transparent
                                                opacity={0.7}
                                            />
                                        </mesh>
                                    </group>
                                );
                            })}
                            
                            {/* Ring connections for enhancer groups with multiple beads (only when showing analysis result) */}
                            {showAnalysisResult && enhancerGroups.map((group, groupIdx) => {
                                // Get 3D coordinates for all beads in this group
                                const points = group.beadIndices.map(beadIdx => {
                                    const coord = coordinates[beadIdx];
                                    if (!coord) return null;
                                    // coordinates are already THREE.Vector3, clone them
                                    return coord.clone();
                                }).filter(p => p !== null);
                                
                                // Need at least 2 points to create a ring
                                if (points.length < 2) return null;
                                
                                // For 2 points, we need to add intermediate points to make a proper loop
                                let curvePoints = points;
                                if (points.length === 2) {
                                    // Create a loop by adding offset points
                                    const p1 = points[0];
                                    const p2 = points[1];
                                    const mid = new THREE.Vector3().addVectors(p1, p2).multiplyScalar(0.5);
                                    const dir = new THREE.Vector3().subVectors(p2, p1).normalize();
                                    // Create perpendicular offset
                                    const perp = new THREE.Vector3(-dir.y, dir.x, dir.z).normalize().multiplyScalar(5);
                                    const offset1 = mid.clone().add(perp);
                                    const offset2 = mid.clone().sub(perp);
                                    curvePoints = [p1, offset1, p2, offset2];
                                }
                                
                                // Create a closed curve that passes through all bead centers
                                const curve = new THREE.CatmullRomCurve3(curvePoints, true, 'catmullrom', 0.5);
                                
                                // Generate tube geometry from the curve
                                const tubeGeometry = new THREE.TubeGeometry(curve, curvePoints.length * 16, 0.3, 8, true);
                                
                                // Determine opacity based on hover state
                                const isHovered = hoveredRing?.type === 'enhancer' && hoveredRing?.index === groupIdx;
                                const opacity = hoveredRing && !isHovered ? 0.05 : 0.9;
                                const emissiveIntensity = isHovered ? 1.2 : 0.8;
                                
                                return (
                                    <group key={`enhancer-ring-${groupIdx}`}>
                                        <mesh 
                                            geometry={tubeGeometry}
                                            onPointerOver={() => setHoveredRing({ type: 'enhancer', index: groupIdx })}
                                            onPointerOut={() => setHoveredRing(null)}
                                        >
                                            <meshStandardMaterial
                                                color="#FF6B9D"
                                                emissive="#FF6B9D"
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
                            
                            {/* Rings for significant combinations from API */}
                            {showAnalysisResult && significantCombinations.map((combination, combIdx) => {
                                const beadIds = combination.bead_ids;
                                
                                // Need at least 2 beads to form a ring
                                if (!beadIds || beadIds.length < 2) return null;
                                
                                // Get 3D coordinates for all beads in this combination
                                const points = beadIds.map(beadIdx => {
                                    const coord = coordinates[beadIdx];
                                    if (!coord) return null;
                                    return coord.clone();
                                }).filter(p => p !== null);
                                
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
                                
                                const curve = new THREE.CatmullRomCurve3(curvePoints, true, 'catmullrom', 0.5);
                                const tubeGeometry = new THREE.TubeGeometry(curve, curvePoints.length * 20, 0.3, 8, true);
                                
                                // Use different colors for different combinations
                                const colors = ['#FF6B9D', '#00FF88', '#FFD700', '#00BFFF', '#FF4500', '#9370DB'];
                                const color = colors[combIdx % colors.length];
                                
                                // Determine opacity based on hover state
                                const isHovered = hoveredRing?.type === 'combination' && hoveredRing?.index === combIdx;
                                const opacity = hoveredRing && !isHovered ? 0.2 : 0.9;
                                const emissiveIntensity = isHovered ? 1.2 : 0.8;
                                
                                return (
                                    <group key={`significant-combination-ring-${combIdx}`}>
                                        <mesh 
                                            geometry={tubeGeometry}
                                            onPointerOver={() => setHoveredRing({ type: 'combination', index: combIdx })}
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
                        </Canvas>
                    </div>

                    {/* XYZ Axis Indicator - now positioned relative to the canvas container */}
                    <div style={{
                        position: 'absolute',
                        bottom: 20,
                        left: 20,
                        width: 120,
                        height: 120,
                        zIndex: 10
                    }}>
                        <Canvas
                            camera={{ position: [0, 0, 50], fov: 75 }}
                            style={{ width: '100%', height: '100%' }}
                            gl={{ alpha: true }}
                        >
                            <ambientLight intensity={0.8} />
                            <directionalLight position={[5, 5, 5]} intensity={1} />
                            <AxisIndicator cameraRotation={cameraRotation} />
                        </Canvas>
                    </div>

                    {/* CurrentChainDistanceHeatmap positioned relative to the canvas container */}
                    {(chromosomeCurrentSampleDistanceVector?.length ?? 0) > 0 && (
                        <div style={{ width: 200, aspectRatio: "1", position: 'absolute', bottom: 10, right: 10, zIndex: 10 }}>
                            <CurrentChainDistanceHeatmap
                                chromosomeCurrentSampleDistanceVector={chromosomeCurrentSampleDistanceVector}
                                onHeatmapHover={handleHeatmapHover}
                                onHeatmapClick={handleHeatmapClick}
                                hoveredHeatmapCoord={hoveredHeatmapCoord}
                                clickedHeatmapCoord={clickedHeatmapCoord}
                            />
                        </div>
                    )}
                    </div>
            )}
            </div>

            {/* Tutorial Drawer */}
            <Drawer
                title="How to Generate Distances"
                placement="left"
                width="40.5%"
                open={drawerOpen}
                onClose={() => setDrawerOpen(false)}
                styles={{ body: { padding: 16 } }}
            >
                <div ref={canvasContainerRef} style={{ display: 'none' }} />
                <div ref={colorPickerRef} style={{ display: 'none' }} />
                <div ref={generateDistanceRef} style={{ display: 'none' }} />
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', margin: '12px' }}>
                    <span>1. Select <strong style={{ color: '#3182bd' }}>first bead</strong> you are interested in</span>
                </div>
                <img
                    src="/Distance_step1.png"
                    alt="Chromosome 3D tutorial"
                    style={{ width: '70%', height: 'auto', borderRadius: 4 }}
                />
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', margin: '12px' }}>
                    <span>2. Change selected bead <strong style={{ color: '#3182bd' }}>color</strong></span>
                </div>
                <img
                    src="/Distance_step2.png"
                    alt="Chromosome 3D tutorial"
                    style={{ width: '70%', height: 'auto', borderRadius: 4 }}
                />
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', margin: '12px' }}>
                    <span>3. Select <strong style={{ color: '#3182bd' }}>Second bead</strong> you are interested in</span>
                </div>
                <img
                    src="/Distance_step3.png"
                    alt="Chromosome 3D tutorial"
                    style={{ width: '70%', height: 'auto', borderRadius: 4 }}
                />
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', margin: '12px' }}>
                    <span>4. Change selected bead <strong style={{ color: '#3182bd' }}>color</strong></span>
                </div>
                <img
                    src="/Distance_step4.png"
                    alt="Chromosome 3D tutorial"
                    style={{ width: '70%', height: 'auto', borderRadius: 4 }}
                />
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', margin: '12px' }}>
                    <span>5. Click <strong style={{ color: '#3182bd' }}>Generate Distance</strong> button</span>
                </div>
                <img
                    src="/Distance_step5.png"
                    alt="Chromosome 3D tutorial"
                    style={{ width: '70%', height: 'auto', borderRadius: 4 }}
                />
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', margin: '12px' }}>
                    <span><strong style={{ color: '#3182bd' }}> Distances across multiple beads are supported; just select as many as beads you want to analyze</strong></span>
                </div>
            </Drawer>
        </div>
    );
};
