import { lazy, Suspense } from 'react'
import { BrowserRouter, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import App from './App'

const IAMDetails = lazy(() => import('./IAMDetails'))
const IamLab = lazy(() => import('./lab/IamLab'))

function LabRoute() {
  const location = useLocation()
  const navigate = useNavigate()
  const mode = new URLSearchParams(location.search).get('mode') === 'sandbox' ? 'sandbox' : 'missions'

  return (
    <Suspense fallback={<main className="w">Loading IAM Lab...</main>}>
      <IamLab mode={mode} onClose={() => navigate('/', { replace: true })} />
    </Suspense>
  )
}

export default function AppRoutes() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<App />} />
        <Route path="/lab" element={<LabRoute />} />
        <Route path="/iam" element={<Suspense fallback={<main className="w">Loading IAM guide...</main>}><IAMDetails /></Suspense>} />
        <Route path="/iam/questions/:topicId" element={<Suspense fallback={<main className="w">Loading IAM guide...</main>}><IAMDetails /></Suspense>} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  )
}
