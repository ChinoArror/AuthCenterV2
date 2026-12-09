import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Routes, Route } from 'react-router-dom';
import App from './App.tsx';
import './index.css';
import { Toaster } from './ui';
import { installAccountFetch } from './accountRouting';
import { installReasonSuggestions } from './reasonSuggest';

// Pages under /user/N tag their own API requests with that tab's account index (see accountRouting.ts).
installAccountFetch();

installReasonSuggestions();
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <Routes>
        <Route path="/*" element={<App />} />
      </Routes>
      <Toaster />
    </BrowserRouter>
  </StrictMode>,
);
