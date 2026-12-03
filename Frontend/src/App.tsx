import './App.css'
import { BrowserRouter, Routes, Route, useSearchParams } from 'react-router-dom'
import HomePage from './pages/HomePage'
import ChromosomeViewer3D from './components/ChromosomeViewer3D'
import { LoadingProvider } from './contexts/LoadingProvider'
import { DEFAULT_EXAMPLE_DATA } from './utils/exampleData'

function intParam(value: string | null, fallback: number): number {
  const parsed = parseInt(value ?? '', 10)
  return Number.isNaN(parsed) ? fallback : parsed
}

function ViewerPage() {
  const [searchParams] = useSearchParams()

  return (
    <div style={{ width: '100vw', height: '100vh', overflow: 'hidden' }}>
      <ChromosomeViewer3D
        sessionId={searchParams.get('sessionId') ?? undefined}
        cellLine={searchParams.get('cellLine') || DEFAULT_EXAMPLE_DATA.cellLine}
        chrId={searchParams.get('chrId') || DEFAULT_EXAMPLE_DATA.chrId}
        startValue={intParam(searchParams.get('startValue'), DEFAULT_EXAMPLE_DATA.startValue)}
        endValue={intParam(searchParams.get('endValue'), DEFAULT_EXAMPLE_DATA.endValue)}
        sampleId={intParam(searchParams.get('sampleId'), DEFAULT_EXAMPLE_DATA.sampleId)}
      />
    </div>
  )
}

function App() {
  return (
    <LoadingProvider>
      <BrowserRouter basename={import.meta.env.BASE_URL}>
        <Routes>
          <Route path="/" element={<HomePage />} />
          <Route path="/viewer" element={<ViewerPage />} />
        </Routes>
      </BrowserRouter>
    </LoadingProvider>
  )
}

export default App
