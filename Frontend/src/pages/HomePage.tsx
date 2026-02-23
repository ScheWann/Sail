import { Button, Dropdown, Typography, message } from 'antd';
import type { MenuProps } from 'antd';
import { useNavigate } from 'react-router-dom';
import { DatabaseOutlined, UploadOutlined } from '@ant-design/icons';
import { useLoading } from '../contexts/LoadingContext';

const { Title, Text } = Typography;

// Example data definitions - key is display name, value is sampleId
const EXAMPLE_DATA_OPTIONS: Record<string, number> = {
  'Calu3-Chr8-127200000-127750000': 1422,
  // Add more example data options here in the future
  // 'GM12878-Chr8-127200000-127750000': 4193,
  // 'monocytes-Chr8-127200000-127750000': 2805,
};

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
    sampleId: EXAMPLE_DATA_OPTIONS[option],
  };
};

// Build file paths from parsed parameters
const buildDataPaths = (params: { cellLine: string; chrId: string; startValue: number; endValue: number }) => {
  const { cellLine, chrId, startValue, endValue } = params;
  return {
    tracksPath: `/Data/Tracks/${cellLine}_${chrId}_${startValue}_${endValue}_tracks_data.json`,
    chromHMMPath: `/Data/Tracks/${cellLine}_${chrId}_${startValue}_${endValue}_all_chromhmm_bins.csv`,
    positionPath: `/Data/Example/${cellLine}_${chrId}_${startValue}_${endValue}_original_position.csv`,
    genesPath: '/Data/gene_list.csv',
  };
};

const HomePage = () => {
  const navigate = useNavigate();
  const { startLoading, updateProgress, finishLoading } = useLoading();

  const handleExampleDataClick = async (option: string) => {
    const params = parseExampleDataOption(option);
    if (!params) return;

    startLoading();

    try {
      const paths = buildDataPaths(params);

      // Pre-fetch position data (3D structure) - 0% to 17%
      updateProgress(0, 'Loading 3D structure data...');
      const positionResponse = await fetch(paths.positionPath);
      if (!positionResponse.ok) throw new Error('Failed to load 3D structure data');
      updateProgress(17, 'Loading tracks data...');

      // Pre-fetch tracks data - 17% to 34%
      const tracksResponse = await fetch(paths.tracksPath);
      if (!tracksResponse.ok) throw new Error('Failed to load tracks data');
      updateProgress(34, 'Loading ChromHMM data...');

      // Pre-fetch ChromHMM data - 34% to 51%
      const chromHMMResponse = await fetch(paths.chromHMMPath);
      if (!chromHMMResponse.ok) throw new Error('Failed to load ChromHMM data');
      updateProgress(51, 'Loading gene annotations...');

      // Pre-fetch genes data - 51% to 68%
      const genesResponse = await fetch(paths.genesPath);
      if (!genesResponse.ok) throw new Error('Failed to load gene annotations');
      updateProgress(68, 'Initializing 3D viewer...');

      // Navigate to viewer (loading continues until 3D rendering completes)
      const searchParams = new URLSearchParams({
        cellLine: params.cellLine,
        chrId: params.chrId,
        startValue: params.startValue.toString(),
        endValue: params.endValue.toString(),
        sampleId: params.sampleId.toString(),
      });
      navigate(`/viewer?${searchParams.toString()}`);
    } catch (error) {
      console.error('Error loading data:', error);
      message.error(`Failed to load data: ${error instanceof Error ? error.message : 'Unknown error'}`);
      finishLoading();
    }
  };

  const items: MenuProps['items'] = Object.keys(EXAMPLE_DATA_OPTIONS).map((option, index) => ({
    key: `example-${index}`,
    label: (
      <span style={{ padding: '4px 8px', display: 'block', color: 'rgba(255, 255, 255, 0.85)' }}>
        {option}
      </span>
    ),
    onClick: () => handleExampleDataClick(option),
  }));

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
                width: '400px',
                minWidth: '400px',
                maxWidth: '400px',
                padding: 0,
              },
            }}
            trigger={['hover']}
            placement="bottom"
            overlayStyle={{
              width: '400px',
              padding: 0,
            }}
          >
            <Button
              size="large"
              icon={<DatabaseOutlined />}
              style={{
                width: '400px',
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
              width: '400px',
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
