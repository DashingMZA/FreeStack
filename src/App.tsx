import React, { Component, Suspense, lazy, useEffect, useState, type ReactNode } from 'react';
import { useRouter, type NavigateOptions } from './lib/router/useRouter';
import { getBackNavigationMeta } from './lib/router/navigationHistory';
import { getCategoryBySlug, getOfferBySlug } from './lib/data/resources';
import { parseCategoryPagePath } from './lib/data/pagination';
import { getSeoCollectionBySlug } from './lib/seo/collections';
import { isLikelyNetworkOrLoadMessage } from './lib/errors/errorClassification';
import { SiteHeader } from './components/layout/SiteHeader';
import { SiteFooter } from './components/layout/SiteFooter';
import { ErrorFallbackPage } from './components/layout/ErrorFallbackPage';
import { HomePage } from './pages/HomePage';

function lazyWithRetry<T extends React.ComponentType<any>>(
  importer: () => Promise<{ default: T }>
) {
  return lazy(async () => {
    try {
      return await importer();
    } catch (firstError) {
      const msg = firstError instanceof Error ? firstError.message : String(firstError ?? '');
      const isChunkError =
        /dynamically imported module|importing a module script|chunk/i.test(msg);

      if (
        typeof window !== 'undefined' &&
        (typeof navigator === 'undefined' || navigator.onLine) &&
        isChunkError
      ) {
        // Retry once after a short delay to ride out brief dev-server restarts or hiccups
        await new Promise((resolve) => window.setTimeout(resolve, 300));
        try {
          return await importer();
        } catch {
          // Fall through to guarded one-time reload or error boundary
        }

        try {
          const key = 'freestack-chunk-reload-ts';
          const lastReload = Number(window.sessionStorage.getItem(key) || '0');
          const now = Date.now();
          if (now - lastReload > 15_000) {
            window.sessionStorage.setItem(key, String(now));
            window.location.reload();
            return new Promise<never>(() => {});
          }
        } catch {
          // Ignore storage errors
        }
      }
      throw firstError;
    }
  });
}

// Route-level code splitting for all secondary routes
const ExplorePage = lazyWithRetry(() =>
  import('./pages/ExplorePage').then((m) => ({ default: m.ExplorePage }))
);
const CategoriesPage = lazyWithRetry(() =>
  import('./pages/CategoriesPage').then((m) => ({ default: m.CategoriesPage }))
);
const CategoryDetailPage = lazyWithRetry(() =>
  import('./pages/CategoryDetailPage').then((m) => ({ default: m.CategoryDetailPage }))
);
const OfferDetailPage = lazyWithRetry(() =>
  import('./pages/OfferDetailPage').then((m) => ({ default: m.OfferDetailPage }))
);
const LearningPage = lazyWithRetry(() =>
  import('./pages/LearningPage').then((m) => ({ default: m.LearningPage }))
);
const StudentsPage = lazyWithRetry(() =>
  import('./pages/StudentsPage').then((m) => ({ default: m.StudentsPage }))
);
const SavedOffersPage = lazyWithRetry(() =>
  import('./pages/SavedOffersPage').then((m) => ({ default: m.SavedOffersPage }))
);
const AboutPage = lazyWithRetry(() =>
  import('./pages/AboutPage').then((m) => ({ default: m.AboutPage }))
);
const DesignSystemPage = lazyWithRetry(() =>
  import('./pages/DesignSystemPage').then((m) => ({ default: m.DesignSystemPage }))
);
const LegalCenterPage = lazyWithRetry(() =>
  import('./pages/LegalCenterPage').then((m) => ({ default: m.LegalCenterPage }))
);
const CollectionsIndexPage = lazyWithRetry(() =>
  import('./pages/CollectionsIndexPage').then((m) => ({ default: m.CollectionsIndexPage }))
);
const CollectionDetailPage = lazyWithRetry(() =>
  import('./pages/CollectionDetailPage').then((m) => ({ default: m.CollectionDetailPage }))
);

/**
 * Geometry-stable route placeholder.
 *
 * A tall fixed-height shell keeps `main` (flex-1) taller than the viewport so the
 * footer starts below the fold. Replacing this with the real route therefore moves
 * no visible element, which is what keeps CLS at ~0: the previous behaviour rendered
 * a 60vh spacer, then a tall card grid, then the page skeleton, so the footer and the
 * content grid visibly jumped three times before the page settled.
 *
 * The spinner is absolutely-positioned inside the flex box, so it never affects layout.
 */
function RouteShell() {
  return (
    <div
      className="relative min-h-screen"
      aria-busy="true"
      aria-label="Loading page"
    >
      <span
        aria-hidden="true"
        className="absolute left-1/2 top-24 -ml-3 h-6 w-6 rounded-full border-2 border-midnight-mouth/15 border-t-midnight-mouth/60 animate-spin"
      />
    </div>
  );
}

interface RouteErrorBoundaryState {
  hasError: boolean;
  errorMessage: string | null;
}

class RouteErrorBoundary extends Component<
  { routeKey: string; onNavigate: (path: string) => void; children: ReactNode },
  RouteErrorBoundaryState
> {
  state: RouteErrorBoundaryState = { hasError: false, errorMessage: null };

  static getDerivedStateFromError(error: unknown): RouteErrorBoundaryState {
    const msg = error instanceof Error ? error.message : 'Unable to load this view.';
    return { hasError: true, errorMessage: msg };
  }

  componentDidUpdate(prevProps: { routeKey: string }) {
    if (prevProps.routeKey !== this.props.routeKey && this.state.hasError) {
      this.setState({ hasError: false, errorMessage: null });
    }
  }

  render() {
    if (this.state.hasError) {
      const online = typeof navigator !== 'undefined' ? navigator.onLine : true;
      const handleRetry = () => {
        this.setState({ hasError: false, errorMessage: null });
        if (typeof window !== 'undefined') {
          window.location.reload();
        }
      };
      return (
        <ErrorFallbackPage
          explicitVariant={online ? 'load_error' : 'offline'}
          errorMessage={this.state.errorMessage}
          onNavigate={this.props.onNavigate}
          onRetry={handleRetry}
        />
      );
    }
    return this.props.children;
  }
}

export default function App() {
  const { pathname, params, previousPath, navigate, goBack } = useRouter();
  const [isOnline, setIsOnline] = useState<boolean>(true);
  const [globalLoadError, setGlobalLoadError] = useState<string | null>(null);
  const [retrySeed, setRetrySeed] = useState(0);

  useEffect(() => {
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setIsOnline(false);
    }
    const handleOnline = () => {
      setIsOnline(true);
      setGlobalLoadError(null);
    };
    const handleOffline = () => {
      setIsOnline(false);
    };
    const handleCustomLoadError = (event: Event) => {
      const detail = (event as CustomEvent<{ message?: string }>).detail;
      setGlobalLoadError(detail?.message || 'Failed to load website bundle.');
    };
    const handleUnhandledRejection = (event: PromiseRejectionEvent) => {
      const reason = event.reason;
      const msg =
        reason instanceof Error
          ? reason.message
          : typeof reason === 'string'
            ? reason
            : '';
      if (isLikelyNetworkOrLoadMessage(msg) && /chunk|module|import/i.test(msg)) {
        event.preventDefault();
        setGlobalLoadError(msg);
      }
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    window.addEventListener('freestack:load-error', handleCustomLoadError);
    window.addEventListener('unhandledrejection', handleUnhandledRejection);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('freestack:load-error', handleCustomLoadError);
      window.removeEventListener('unhandledrejection', handleUnhandledRejection);
    };
  }, []);

  useEffect(() => {
    if (!isOnline || globalLoadError) {
      document.title = 'Connection Issue (404) — FreeStack';
      return;
    }

    let title = 'FreeStack — 7,800+ Free Dev Tools, AI, MCP & APIs';
    if (pathname === '/explore') title = 'Explore 7,800+ Free Dev Tools, AI & APIs | FreeStack';
    else if (pathname === '/collections') title = 'Curated Free Developer Stacks & Guides | FreeStack';
    else if (pathname.startsWith('/collections/')) {
      const colSlug = pathname.replace('/collections/', '').replace(/\/$/, '');
      const col = getSeoCollectionBySlug(colSlug);
      title = col ? col.title : 'Page Not Found (404) — FreeStack';
    } else if (pathname === '/search') title = 'Search Free Developer Resources — FreeStack';
    else if (pathname === '/categories') title = 'All 11 Free Developer Tool Categories | FreeStack';
    else if (pathname.startsWith('/category/')) {
      const categoryLocation = parseCategoryPagePath(pathname);
      const catName = categoryLocation ? getCategoryBySlug(categoryLocation.slug)?.name : undefined;
      if (catName) {
        title =
          categoryLocation && categoryLocation.page > 1
            ? `${catName} — Page ${categoryLocation.page} | FreeStack`
            : `${catName} — Free Tools | FreeStack`;
      } else {
        title = 'Category Resources — FreeStack';
      }
    } else if (pathname.startsWith('/offer/')) {
      const slug = pathname.replace('/offer/', '').replace(/\/$/, '');
      const offerName = getOfferBySlug(slug)?.identity.name;
      title = offerName ? `${offerName} Free Limits | FreeStack` : 'Resource Details — FreeStack';
    } else if (pathname === '/learning') title = 'Free Coding Courses, Books & Roadmaps | FreeStack';
    else if (pathname === '/students') title = 'Free Student Dev Packs & Cloud Credits | FreeStack';
    else if (pathname === '/saved') title = 'Saved Free Developer Stack — FreeStack';
    else if (pathname === '/about') title = 'About FreeStack & Verification Policy — FreeStack';
    else if (pathname === '/privacy') title = 'Privacy Policy (GDPR, CCPA & DPDP) — FreeStack';
    else if (pathname === '/privacy-requests') title = 'Privacy Requests & Data Controls — FreeStack';
    else if (pathname === '/terms') title = 'Terms of Service & Disclaimers — FreeStack';
    else if (pathname === '/design-system') title = 'FreeStack UI Design System & Tokens — FreeStack';
    else if (pathname !== '/' && pathname !== '') title = 'Page Not Found (404) — FreeStack';
    document.title = title;
  }, [pathname, isOnline, globalLoadError]);

  const handleNavigate = (to: string, options?: NavigateOptions) => {
    setGlobalLoadError(null);
    navigate(to, options);
  };

  const handleBack = (fallbackPath?: string) => {
    setGlobalLoadError(null);
    goBack(fallbackPath);
  };

  const handleRecoverConnection = async () => {
    if (typeof navigator !== 'undefined' && navigator.onLine) {
      setIsOnline(true);
    }
    try {
      const res = await fetch('/api/health', { cache: 'no-store' });
      if (res.ok) {
        setIsOnline(true);
        setGlobalLoadError(null);
        setRetrySeed((s) => s + 1);
        return;
      }
    } catch {
      // Keep error state visible if still unreachable
    }
  };

  const renderPage = () => {
    if (!isOnline || globalLoadError) {
      return (
        <ErrorFallbackPage
          explicitVariant={!isOnline ? 'offline' : 'load_error'}
          errorMessage={globalLoadError}
          onRetry={handleRecoverConnection}
          onNavigate={handleNavigate}
          backLabel="Return Home"
          backHref="/"
        />
      );
    }

    if (pathname === '/' || pathname === '') {
      return <HomePage onNavigate={handleNavigate} />;
    }
    if (pathname === '/explore') {
      return <ExplorePage searchParams={params} onNavigate={handleNavigate} mode="explore" />;
    }
    if (pathname === '/search') {
      return <ExplorePage searchParams={params} onNavigate={handleNavigate} mode="search" />;
    }
    if (pathname === '/collections') {
      return <CollectionsIndexPage onNavigate={handleNavigate} onBack={handleBack} />;
    }
    if (pathname.startsWith('/collections/')) {
      const colSlug = pathname.replace('/collections/', '').replace(/\/$/, '');
      return (
        <CollectionDetailPage
          key={colSlug}
          slug={colSlug}
          onNavigate={handleNavigate}
          onBack={handleBack}
          previousPath={previousPath}
        />
      );
    }
    if (pathname === '/categories') {
      return <CategoriesPage searchParams={params} onNavigate={handleNavigate} />;
    }
    if (pathname.startsWith('/category/')) {
      const categoryLocation = parseCategoryPagePath(pathname);
      if (categoryLocation) {
        return (
          <CategoryDetailPage
            key={`${categoryLocation.slug}-${categoryLocation.page}`}
            slug={categoryLocation.slug}
            page={categoryLocation.page}
            searchParams={params}
            onNavigate={handleNavigate}
            onBack={handleBack}
            previousPath={previousPath}
          />
        );
      }
      return (
        <ErrorFallbackPage
          explicitVariant="not_found"
          notFound
          onNavigate={handleNavigate}
          onBack={() => handleBack('/categories')}
          backLabel="Back to categories"
          backHref="/categories"
        />
      );
    }
    if (pathname.startsWith('/offer/')) {
      const slug = pathname.replace('/offer/', '').replace(/\/$/, '');
      return (
        <OfferDetailPage
          key={slug}
          slug={slug}
          onNavigate={handleNavigate}
          onBack={handleBack}
          previousPath={previousPath}
        />
      );
    }
    if (pathname === '/learning') {
      return <LearningPage searchParams={params} onNavigate={handleNavigate} />;
    }
    if (pathname === '/students') {
      return <StudentsPage searchParams={params} onNavigate={handleNavigate} />;
    }
    if (pathname === '/saved') {
      return (
        <SavedOffersPage
          onNavigate={handleNavigate}
          onBack={handleBack}
          previousPath={previousPath}
        />
      );
    }
    if (pathname === '/about') {
      return <AboutPage onNavigate={handleNavigate} />;
    }
    if (pathname === '/privacy') {
      return <LegalCenterPage activeTab="privacy" onNavigate={handleNavigate} />;
    }
    if (pathname === '/privacy-requests') {
      return <LegalCenterPage activeTab="privacy-requests" onNavigate={handleNavigate} />;
    }
    if (pathname === '/terms') {
      return <LegalCenterPage activeTab="terms" onNavigate={handleNavigate} />;
    }
    if (pathname === '/design-system') {
      return (
        <DesignSystemPage
          onNavigate={handleNavigate}
          onBack={handleBack}
          previousPath={previousPath}
        />
      );
    }

    const notFoundBackMeta = getBackNavigationMeta(previousPath, '/', {
      getCategoryName: (slug) => getCategoryBySlug(slug)?.name,
      getOfferName: (slug) => getOfferBySlug(slug)?.identity.name,
    });

    return (
      <ErrorFallbackPage
        explicitVariant="not_found"
        notFound
        onNavigate={handleNavigate}
        onBack={() => handleBack('/')}
        backLabel={notFoundBackMeta.label}
        backHref={notFoundBackMeta.targetHref}
      />
    );
  };

  return (
    <div className="min-h-dvh flex flex-col bg-paper text-ink overflow-x-clip">
      <SiteHeader currentPath={pathname} onNavigate={handleNavigate} />
      <main className="flex-1 min-w-0">
        <RouteErrorBoundary routeKey={`${pathname}-${retrySeed}`} onNavigate={handleNavigate}>
          <Suspense fallback={<RouteShell />}>{renderPage()}</Suspense>
        </RouteErrorBoundary>
      </main>
      <SiteFooter onNavigate={handleNavigate} />
    </div>
  );
}
