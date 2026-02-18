import { useState } from 'react';
import { Button, Dropdown, Typography, Progress, message } from 'antd';
import type { MenuProps } from 'antd';
import { useNavigate } from 'react-router-dom';
import { DatabaseOutlined, UploadOutlined } from '@ant-design/icons';

const { Title, Text } = Typography;

// Example data definitions - add more entries here for additional example datasets
const EXAMPLE_DATA_OPTIONS = [
  'Calu3-Chr8-127200000-127750000',
  // Add more example data options here in the future
  // e.g., 'HeLa-Chr1-50000000-51000000',
];

// Parse example data option string to extract parameters
const parseExampleDataOption = (option: string) => {
  const parts = option.split('-');
  if (parts.length !== 4) {
    console.error('Invalid example data format:', option);
    return null;
  }
  return {
    cellLine: parts[0],
    chrId: parts[1].toLowerCase(), // Convert Chr8 to chr8
    startValue: parseInt(parts[2], 10),
    endValue: parseInt(parts[3], 10),
  };
};

// Build file paths from parsed parameters
const buildDataPaths = (params: { cellLine: string; chrId: string; startValue: number; endValue: number }) => {
  const { cellLine, chrId, startValue, endValue } = params;
  return {
    tracksPath: `/Data/Tracks/${cellLine}_${chrId}_${startValue}_${endValue}_tracks_data.json`,
    chromHMMPath: `/Data/${cellLine}_${chrId}_${startValue}_${endValue}_all_chromhmm_bins.csv`,
    positionPath: `/Data/Example/${cellLine}_${chrId}_${startValue}_${endValue}_original_position.csv`,
    genesPath: '/Data/gene_list.csv',
  };
};

const HomePage = () => {
  const navigate = useNavigate();
  const [loading, setLoading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [loadingText, setLoadingText] = useState('');

  const handleExampleDataClick = async (option: string) => {
    const params = parseExampleDataOption(option);
    if (!params) return;

    setLoading(true);
    setProgress(0);
    setLoadingText('Initializing...');

    try {
      const paths = buildDataPaths(params);
      const totalFiles = 4;
      let loadedFiles = 0;

      const updateProgress = (fileName: string) => {
        loadedFiles++;
        setProgress(Math.round((loadedFiles / totalFiles) * 100));
        setLoadingText(`Loading ${fileName}...`);
      };

      // Pre-fetch position data (3D structure)
      setLoadingText('Loading 3D structure data...');
      const positionResponse = await fetch(paths.positionPath);
      if (!positionResponse.ok) throw new Error('Failed to load 3D structure data');
      updateProgress('3D structure data');

      // Pre-fetch tracks data
      setLoadingText('Loading tracks data...');
      const tracksResponse = await fetch(paths.tracksPath);
      if (!tracksResponse.ok) throw new Error('Failed to load tracks data');
      updateProgress('tracks data');

      // Pre-fetch ChromHMM data
      setLoadingText('Loading ChromHMM data...');
      const chromHMMResponse = await fetch(paths.chromHMMPath);
      if (!chromHMMResponse.ok) throw new Error('Failed to load ChromHMM data');
      updateProgress('ChromHMM data');

      // Pre-fetch genes data
      setLoadingText('Loading gene annotations...');
      const genesResponse = await fetch(paths.genesPath);
      if (!genesResponse.ok) throw new Error('Failed to load gene annotations');
      updateProgress('gene annotations');

      setLoadingText('Ready!');
      setProgress(100);

      // Small delay to show 100% before navigating
      await new Promise(resolve => setTimeout(resolve, 300));

      // Navigate to viewer
      const searchParams = new URLSearchParams({
        cellLine: params.cellLine,
        chrId: params.chrId,
        startValue: params.startValue.toString(),
        endValue: params.endValue.toString(),
      });
      navigate(`/viewer?${searchParams.toString()}`);
    } catch (error) {
      console.error('Error loading data:', error);
      message.error(`Failed to load data: ${error instanceof Error ? error.message : 'Unknown error'}`);
      setLoading(false);
      setProgress(0);
    }
  };

  const items: MenuProps['items'] = EXAMPLE_DATA_OPTIONS.map((option, index) => ({
    key: `example-${index}`,
    label: (
      <span style={{ padding: '4px 8px', display: 'block', color: 'rgba(255, 255, 255, 0.85)' }}>
        {option}
      </span>
    ),
    onClick: () => handleExampleDataClick(option),
  }));

  // Loading screen with progress bar
  if (loading) {
    return (
      <div
        style={{
          width: '100vw',
          height: '100vh',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'center',
          alignItems: 'center',
          background: '#0a1929',
          overflow: 'hidden',
        }}
      >
        <Title
          level={2}
          style={{
            fontSize: '28px',
            fontWeight: 600,
            color: '#fff',
            marginBottom: '40px',
          }}
        >
          ChromVIS
        </Title>
        
        <div
          style={{
            width: '400px',
            padding: '32px 40px',
            background: 'rgba(30, 41, 59, 0.95)',
            borderRadius: '12px',
            border: '1px solid rgba(100, 116, 139, 0.5)',
          }}
        >
          <Text
            style={{
              fontSize: '15px',
              color: 'rgba(255, 255, 255, 0.85)',
              display: 'block',
              marginBottom: '20px',
              textAlign: 'center',
            }}
          >
            {loadingText}
          </Text>
          
          <Progress
            percent={progress}
            strokeColor={{
              '0%': '#00d9ff',
              '100%': '#00ff88',
            }}
            trailColor="rgba(100, 116, 139, 0.3)"
            showInfo={true}
            style={{ marginBottom: '8px' }}
          />
          
          <Text
            style={{
              fontSize: '12px',
              color: 'rgba(255, 255, 255, 0.5)',
              display: 'block',
              textAlign: 'center',
              marginTop: '16px',
            }}
          >
            Loading chromosome structure and annotation data...
          </Text>
        </div>
      </div>
    );
  }

  return (
    <div
      style={{
        width: '100vw',
        height: '100vh',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'center',
        alignItems: 'center',
        background: '#0a1929',
        overflow: 'hidden',
      }}
    >
      {/* Header */}
      <div style={{ textAlign: 'center', marginBottom: '60px' }}>
        <Title
          level={1}
          style={{
            fontSize: '42px',
            fontWeight: 600,
            color: '#fff',
            marginBottom: '16px',
            letterSpacing: '-0.5px',
          }}
        >
          ChromVIS
        </Title>
        <Text
          style={{
            fontSize: '17px',
            color: 'rgba(255, 255, 255, 0.65)',
            display: 'block',
            maxWidth: '400px',
            lineHeight: 1.6,
          }}
        >
          3D Chromosome Structure Visualization
        </Text>
      </div>

      {/* Card Container */}
      <div
        style={{
          background: 'rgba(30, 41, 59, 0.95)',
          borderRadius: '12px',
          padding: '48px 56px',
          border: '1px solid rgba(100, 116, 139, 0.5)',
        }}
      >
        <Text
          style={{
            fontSize: '13px',
            color: 'rgba(255, 255, 255, 0.5)',
            textTransform: 'uppercase',
            letterSpacing: '1.5px',
            display: 'block',
            marginBottom: '24px',
            textAlign: 'center',
          }}
        >
          Get Started
        </Text>

        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: '16px',
          }}
        >
          <Dropdown
            menu={{
              items,
              style: {
                minWidth: '200px',
              },
            }}
            trigger={['hover']}
            placement="bottom"
          >
            <Button
              size="large"
              icon={<DatabaseOutlined />}
              style={{
                width: '240px',
                height: '50px',
                fontSize: '15px',
                fontWeight: 500,
                background: 'rgba(0, 217, 255, 0.2)',
                color: '#00d9ff',
                border: '1px solid rgba(0, 217, 255, 0.5)',
                borderRadius: '8px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '8px',
              }}
            >
              Example Data
            </Button>
          </Dropdown>

          <Button
            size="large"
            icon={<UploadOutlined />}
            style={{
              width: '240px',
              height: '50px',
              fontSize: '15px',
              fontWeight: 500,
              background: 'transparent',
              color: 'rgba(255, 255, 255, 0.85)',
              border: '1px solid rgba(100, 116, 139, 0.6)',
              borderRadius: '8px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '8px',
            }}
          >
            Upload
          </Button>
        </div>
      </div>

      {/* Footer hint */}
      <Text
        style={{
          fontSize: '13px',
          color: 'rgba(255, 255, 255, 0.4)',
          marginTop: '40px',
        }}
      >
        Hover over "Example Data" to explore sample datasets
      </Text>
    </div>
  );
};

export default HomePage;
