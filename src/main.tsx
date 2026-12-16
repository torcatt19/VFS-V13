import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import {CreateVideoPanel} from './components/CreateVideoPanel.tsx';
import './index.css';

// ?vista=crear abre solo el panel «Crear vídeo» a pantalla completa (pensado para el teléfono y pantallas pequeñas).
const standaloneCreate = new URLSearchParams(window.location.search).get('vista') === 'crear';

createRoot(document.getElementById('root')!).render(standaloneCreate ? <CreateVideoPanel standalone /> : <App />);
