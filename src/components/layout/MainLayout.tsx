/**
 * Main Application Layout
 *
 * Provides the core UI structure matching the legacy app:
 * - Top navigation bar (app logo, user info, logout)
 * - Left sidebar (References + Notes panels, collapsible)
 * - Tab navigation (Practice, Repertoire, Catalog, Analysis)
 * - Main content area (changes based on active tab)
 *
 * Port from: legacy/frontend/app/(main)/layout.tsx
 *
 * @module components/layout/MainLayout
 */

import type { ParentComponent } from "solid-js";
import {
  createEffect,
  createSignal,
  on,
  onCleanup,
  onMount,
  Show,
} from "solid-js";
import { useAuth } from "../../lib/auth/AuthContext";
import { AudioPlayerProvider } from "../audio/AudioPlayerContext";
import { AudioPlayerOverlay } from "../audio/AudioPlayerOverlay";
import { AnonymousBanner } from "../auth/AnonymousBanner";
import { ReferenceProvider } from "../references/ReferenceProvider";
import { DropZoneOverlays } from "./DropZoneOverlays";
import { MobileControlBarProvider } from "./MobileControlBarContext";
import { Sidebar } from "./Sidebar";
import { useSidebarDock } from "./SidebarDockContext";
import { SidebarResizeProvider } from "./SidebarResizeContext";
import { TabBar, type TabId } from "./TabBar";
import { TopNav } from "./TopNav";

interface MainLayoutProps {
  activeTab?: TabId;
  onTabChange?: (tab: TabId) => void;
}

/**
 * Main Layout Component
 *
 * Wraps all authenticated routes with consistent navigation and layout.
 *
 * @example
 * ```tsx
 * <MainLayout activeTab={activeTab()} onTabChange={setActiveTab}>
 *   <PracticeIndex />
 * </MainLayout>
 * ```
 */
export const MainLayout: ParentComponent<MainLayoutProps> = (props) => {
  const { position: dockPosition } = useSidebarDock();
  const { isAnonymous } = useAuth();
  const [sidebarCollapsed, setSidebarCollapsed] = createSignal(false);
  const [sidebarWidth, setSidebarWidth] = createSignal(320); // Default 320px
  const [isDragging, setIsDragging] = createSignal(false);
  const [shortViewport, setShortViewport] = createSignal(
    globalThis.innerHeight <= 480
  );
  const [shortPanelExpanded, setShortPanelExpanded] = createSignal(false);
  const shortBottomPanel = () => shortViewport() && dockPosition() === "bottom";
  const panelCollapsed = () =>
    shortBottomPanel() ? !shortPanelExpanded() : sidebarCollapsed();

  // Short-window collapse is temporary: keep the saved normal-height preference.
  // Explicit expansion remains available until the constrained layout changes.
  createEffect(on(shortBottomPanel, () => setShortPanelExpanded(false)));

  // Track drag state globally for drop zone visibility
  const handleDragStart = () => {
    console.log("🚀 MainLayout: Drag started, showing drop zones");
    setIsDragging(true);
  };
  const handleDragEnd = () => {
    console.log("🛑 MainLayout: Drag ended, hiding drop zones");
    setIsDragging(false);
  };

  // Separate localStorage keys for mobile/desktop sidebar collapsed state.
  // Defaults to open (false) on both viewports. Mobile-specific key ensures the
  // bottom-dock default stays open without inheriting a desktop "collapsed" pref.
  const COLLAPSED_MOBILE_KEY = "sidebar-collapsed-mobile";
  const COLLAPSED_DESKTOP_KEY = "sidebar-collapsed-desktop";

  const collapsedKey = () =>
    globalThis.innerWidth < 768 ? COLLAPSED_MOBILE_KEY : COLLAPSED_DESKTOP_KEY;

  // Load sidebar state from localStorage on mount
  onMount(() => {
    // Load the correct key based on initial viewport
    const isMobileNow = globalThis.innerWidth < 768;
    const savedCollapsed = localStorage.getItem(
      isMobileNow ? COLLAPSED_MOBILE_KEY : COLLAPSED_DESKTOP_KEY
    );
    // Default for mobile is open (false); only apply saved value if explicitly set
    if (savedCollapsed === "true") {
      setSidebarCollapsed(true);
    }

    const savedWidth = localStorage.getItem("sidebar-width");
    if (savedWidth) {
      const width = Number.parseInt(savedWidth, 10);
      if (!Number.isNaN(width) && width >= 40 && width <= 600) {
        setSidebarWidth(width);
      }
    }

    // On viewport type change (desktop↔mobile), save current state under the
    // outgoing key and restore the saved state for the incoming viewport type.
    let wasMobile = isMobileNow;
    const handleViewportChange = () => {
      setShortViewport(globalThis.innerHeight <= 480);
      const nowMobile = globalThis.innerWidth < 768;
      if (nowMobile !== wasMobile) {
        // Save current collapsed state under the outgoing viewport key
        localStorage.setItem(
          wasMobile ? COLLAPSED_MOBILE_KEY : COLLAPSED_DESKTOP_KEY,
          String(sidebarCollapsed())
        );
        // Restore the saved state for the new viewport (default to open)
        const saved = localStorage.getItem(
          nowMobile ? COLLAPSED_MOBILE_KEY : COLLAPSED_DESKTOP_KEY
        );
        setSidebarCollapsed(saved === "true");
        wasMobile = nowMobile;
      }
    };

    globalThis.addEventListener("resize", handleViewportChange);
    // Properly register cleanup (onMount ignores return values in SolidJS)
    onCleanup(() =>
      globalThis.removeEventListener("resize", handleViewportChange)
    );
  });

  const handleSidebarToggle = () => {
    if (shortBottomPanel()) {
      setShortPanelExpanded((expanded) => !expanded);
      return;
    }
    const newState = !sidebarCollapsed();
    setSidebarCollapsed(newState);
    // Save under the correct viewport key
    localStorage.setItem(collapsedKey(), String(newState));
    // Future: Save to tab_group_main_state table
  };

  const handleSidebarWidthChangeEnd = (width: number) => {
    // Update state and save to localStorage when drag ends
    setSidebarWidth(width);
    localStorage.setItem("sidebar-width", String(width));
    // Future: Save to tab_group_main_state table
  };

  return (
    <AudioPlayerProvider>
      <ReferenceProvider>
        <SidebarResizeProvider>
          <MobileControlBarProvider>
            <div class="h-screen flex flex-col bg-gray-50 dark:bg-gray-900">
              {/* Top Navigation Bar */}
              <TopNav />

              {/* Anonymous User Banner */}
              <Show when={isAnonymous()}>
                <AnonymousBanner
                  onConvert={() => {
                    // Use globalThis.location instead of navigate() due to SolidJS router issues
                    // when called from within nested component callbacks
                    globalThis.location.href = "/login?convert=true";
                  }}
                />
              </Show>

              <div
                class={`flex flex-1 overflow-hidden relative ${(() => {
                  if (dockPosition() === "bottom") return "flex-col-reverse";
                  if (dockPosition() === "right") return "flex-row-reverse";
                  return "flex-row";
                })()}`} // NOSONAR
              >
                {/* Drop Zone Overlays (shown during drag) */}
                <DropZoneOverlays isDragging={isDragging()} />

                {/* Sidebar */}
                <Sidebar
                  collapsed={panelCollapsed()}
                  onToggle={handleSidebarToggle}
                  width={sidebarWidth()}
                  onWidthChange={() => {}} // No-op during drag
                  onWidthChangeEnd={handleSidebarWidthChangeEnd}
                  maxWidth={600}
                  dockPosition={dockPosition()}
                  onDragStart={handleDragStart}
                  onDragEnd={handleDragEnd}
                />

                {/* Main Content Area */}
                <div class="flex-1 flex flex-col overflow-hidden">
                  {/* Tab Navigation - only show if activeTab is provided (Home page) */}
                  <Show when={props.activeTab && props.onTabChange}>
                    <TabBar
                      activeTab={props.activeTab}
                      onTabChange={props.onTabChange!}
                    />
                  </Show>

                  {/* Tab Content - Remove overflow-auto to let child components handle scrolling */}
                  <div class="relative flex-1 overflow-hidden">
                    {props.children}
                    <AudioPlayerOverlay />
                  </div>
                </div>
              </div>
            </div>
          </MobileControlBarProvider>
        </SidebarResizeProvider>
      </ReferenceProvider>
    </AudioPlayerProvider>
  );
};
