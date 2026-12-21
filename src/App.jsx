import React from 'react';
import AshenRealm from './AshenRealm';
import ErrorBoundary from './ErrorBoundary';
import './css/ashen-realm.css';

export default function App() {
  return (
    <ErrorBoundary key="ashen-realm">
      <AshenRealm />
    </ErrorBoundary>
  );
}
