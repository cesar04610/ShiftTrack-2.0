import React from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource/dm-sans/latin-400.css';
import '@fontsource/dm-sans/latin-600.css';
import '@fontsource/manrope/latin-700.css';
import '@fontsource/manrope/latin-800.css';
import './pedir.css';
import Shop from './Shop';
import Courier from './Courier';

// The public pages: what customers and whoever delivers open on their own phones. They do not load
// the staff application, its session or its offline storage.
const [, page, slug = ''] = window.location.pathname.split('/');
createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {page === 'entrega' ? <Courier slug={slug} /> : <Shop slug={slug} />}
  </React.StrictMode>,
);
