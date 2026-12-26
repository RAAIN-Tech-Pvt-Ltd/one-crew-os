import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import { App } from './App.tsx';
import { PageBoundary } from './components/app.tsx';

createRoot(document.getElementById('root')!).render(<StrictMode><PageBoundary><App /></PageBoundary></StrictMode>);
