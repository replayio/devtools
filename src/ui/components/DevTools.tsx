import React, { useEffect, useMemo, useRef, useState } from "react";
import { ConnectedProps, connect } from "react-redux";
import {
  ImperativePanelHandle,
  Panel,
  PanelGroup,
  PanelResizeHandle,
} from "react-resizable-panels";

import QuickOpenModal from "devtools/client/debugger/src/components/QuickOpenModal";
import InspectorContextReduxAdapter from "devtools/client/debugger/src/components/shared/InspectorContextReduxAdapter";
import { getQuickOpenEnabled } from "devtools/client/debugger/src/selectors";
// eslint-disable-next-line no-restricted-imports
import { client } from "protocol/socket";
import { SupportContextRoot } from "replay-next/components/errors/SupportContext";
import { ExpandablesContextRoot } from "replay-next/src/contexts/ExpandablesContext";
import { PointsContextRoot } from "replay-next/src/contexts/points/PointsContext";
import { SelectedFrameContextRoot } from "replay-next/src/contexts/SelectedFrameContext";
import usePreferredFontSize from "replay-next/src/hooks/usePreferredFontSize";
import { recordingTargetCache } from "replay-next/src/suspense/BuildIdCache";
import { setDefaultTags } from "replay-next/src/utils/telemetry";
import { ReplayClientInterface } from "shared/client/types";
import { getTestEnvironment } from "shared/test-suites/RecordingTestMetadata";
import { useGraphQLUserData } from "shared/user-data/GraphQL/useGraphQLUserData";
import { userData } from "shared/user-data/GraphQL/UserData";
import { getRecordingLinkToken } from "shared/utils/recordingLinkToken";
import { getAccessToken, getProcessing } from "ui/actions/app";
import { createSocket, getRecordingLinkExpiredError, setExpectedError } from "ui/actions/session";
import { DevToolsDynamicLoadingMessage } from "ui/components/DevToolsDynamicLoadingMessage";
import { NodePickerContextRoot } from "ui/components/NodePickerContext";
import { RecordingDocumentTitle } from "ui/components/RecordingDocumentTitle";
import TerminalContextAdapter from "ui/components/SecondaryToolbox/TerminalContextAdapter";
import { TestSuiteContextRoot } from "ui/components/TestSuite/views/TestSuiteContext";
import { UnsupportedTarget } from "ui/components/UnsupportedTarget";
import { useGetRecording, useGetRecordingId } from "ui/hooks/recordings";
import { useTrackLoadingIdleTime } from "ui/hooks/tracking";
import { useGetUserInfo, useUserIsAuthor } from "ui/hooks/users";
import { getViewMode } from "ui/reducers/layout";
import { useAppDispatch, useAppSelector } from "ui/setup/hooks";
import { UIState } from "ui/state";
import {
  endUploadWaitTracking,
  maybeSetGuestMixpanelContext,
  trackEventOnce,
} from "ui/utils/mixpanel";

import { selectors } from "../reducers";
import { CommandPaletteModal } from "./CommandPalette/CommandPaletteModal";
import { DevToolsProcessingScreen } from "./DevToolsProcessingScreen";
import FocusContextReduxAdapter from "./FocusContextReduxAdapter";
import Header from "./Header/index";
import KeyboardShortcuts from "./KeyboardShortcuts";
import { KeyModifiers } from "./KeyModifiers";
import LayoutContextAdapter from "./LayoutContextAdapter";
import TimelineContextAdapter from "./SecondaryToolbox/TimelineContextAdapter";
import SelectedFrameContextAdapter from "./SelectedFrameContextAdapter";
import SessionContextAdapter from "./SessionContextAdapter";
import ReplayLogo from "./shared/ReplayLogo";
import SidePanel from "./SidePanel";
import SourcesContextAdapter from "./SourcesContextAdapter";
import Timeline from "./Timeline/Timeline";
import Toolbar from "./Toolbar";
import Video from "./Video/Video";

const Viewer = React.lazy(() => import("./Viewer"));

type DevToolsProps = PropsFromRedux & {
  apiKey?: string;
  replayClient: ReplayClientInterface;
  uploadComplete: boolean;
};

function ViewLoader() {
  const [showLoader, setShowLoader] = useState(false);
  const idRef = useRef<ReturnType<typeof setTimeout>>(null);
  useEffect(() => {
    idRef.current = setTimeout(() => {
      setShowLoader(true);
    }, 5000);

    return () => clearTimeout(idRef.current!);
  });

  if (!showLoader) {
    return null;
  }

  return (
    <div className="absolute flex h-full w-full items-center justify-center bg-chrome">
      <ReplayLogo size="md" color="gray" />
    </div>
  );
}

function Body() {
  const viewMode = useAppSelector(getViewMode);

  const sidePanelRef = useRef<ImperativePanelHandle>(null);

  const [sidePanelCollapsed, setSidePanelCollapsed] = useGraphQLUserData(
    "layout_sidePanelCollapsed"
  );

  const onSidePanelCollapse = (isCollapsed: boolean) => {
    setSidePanelCollapsed(isCollapsed);
  };

  useEffect(() => {
    if (sidePanelCollapsed) {
      sidePanelRef.current?.collapse();
    } else {
      sidePanelRef.current?.expand();
    }
  }, [sidePanelCollapsed]);

  return (
    <div className="vertical-panels">
      <div className="flex h-full flex-row overflow-hidden bg-chrome">
        <Toolbar />
        <PanelGroup autoSaveId="DevTools-horizontal" className="split-box" direction="horizontal">
          <Panel
            className="flex=1 flex h-full overflow-hidden"
            collapsible
            defaultSize={20}
            id="Panel-SidePanel"
            minSize={15}
            onCollapse={() => onSidePanelCollapse(true)}
            onExpand={() => onSidePanelCollapse(false)}
            ref={sidePanelRef}
          >
            <SidePanel />
          </Panel>
          <PanelResizeHandle
            className={`h-full ${sidePanelCollapsed ? "w-0" : "w-1"}`}
            id="PanelResizeHandle-SidePanel"
          />
          <Panel className="flex h-full overflow-hidden" minSize={50}>
            {viewMode === "dev" ? (
              <React.Suspense fallback={<ViewLoader />}>
                <Viewer />
              </React.Suspense>
            ) : (
              <Video />
            )}
          </Panel>
        </PanelGroup>
      </div>
      <Timeline />
    </div>
  );
}

function _DevTools({
  apiKey,
  createSocket,
  loadingFinished,
  replayClient,
  sessionId,
  showCommandPalette,
  uploadComplete,
}: DevToolsProps) {
  const dispatch = useAppDispatch();
  const accessToken = useAppSelector(getAccessToken);
  const isAuthenticated = !!accessToken;
  const recordingId = useGetRecordingId();
  const { recording } = useGetRecording(recordingId);
  const { trackLoadingIdleTime } = useTrackLoadingIdleTime(uploadComplete, recording);
  const { userIsAuthor, loading } = useUserIsAuthor();
  const { id: userId, email: userEmail, loading: userLoading } = useGetUserInfo();
  const processing = useAppSelector(getProcessing);

  // Sanity check to make sure we aren't viewing a recording from an unsupported target
  const [unsupportedTarget, setUnsupportedTarget] = useState<null | string>(null);
  useEffect(() => {
    (async () => {
      const target = await recordingTargetCache.readAsync(replayClient);
      switch (target) {
        case "chromium":
        case "node":
          break;
        case "gecko":
        default:
          setUnsupportedTarget(target);
          break;
      }
    })();
  });

  const isExternalRecording = useMemo(
    () => recording?.user && !recording.user.internal,
    [recording]
  );

  const [enableLargeText] = useGraphQLUserData("global_enableLargeText");

  usePreferredFontSize(enableLargeText);

  useEffect(() => {
    import("./Viewer");
  }, []);
  useEffect(() => {
    // We only track anonymous usage for recording by non-internal users so that
    // test runner cases (e.g. QA Wolf) are excluded.
    // Wait until we start rendering the DevTools component before potentially registering
    // a user as a guest in Mixpanel. This is to avoid sending too many unique distinct guest
    // users to Mixpanel.
    if (!isAuthenticated && isExternalRecording) {
      maybeSetGuestMixpanelContext();
    }
  }, [isAuthenticated, isExternalRecording]);

  useEffect(() => {
    // Preferences cache always initializes itself from localStorage
    // For authenticated users, this method will fetch remote preferences and merge via into the cache.
    userData.initialize(isAuthenticated);
  }, [isAuthenticated]);

  useEffect(() => {
    if (loading) {
      return;
    }

    trackEventOnce("session.devtools_start", {
      userIsAuthor: !!userIsAuthor,
      workspaceUuid: recording?.workspace?.id || null,
    });
  });

  useEffect(() => {
    async function createSocketWithToken() {
      const recordingLinkToken = getRecordingLinkToken();
      if (accessToken) {
        await client.Authentication.setAccessToken({ accessToken });
      } else if (recordingLinkToken) {
        try {
          await client.Authentication.setAccessToken({ accessToken: recordingLinkToken });
        } catch {
          dispatch(setExpectedError(getRecordingLinkExpiredError()));
          return;
        }
      }

      createSocket(recordingId);
    }
    createSocketWithToken();
  }, [accessToken, createSocket, dispatch, recordingId]);

  useEffect(() => {
    if (uploadComplete && loadingFinished) {
      endUploadWaitTracking(sessionId!);
    }
  }, [loadingFinished, uploadComplete, sessionId]);

  useEffect(() => {
    if (loadingFinished) {
      trackLoadingIdleTime(sessionId!);
    }
  }, [loadingFinished, trackLoadingIdleTime, sessionId]);

  useEffect(() => {
    if (!userLoading && recording) {
      const test = recording.metadata?.test;
      const testEnvironment = test ? getTestEnvironment(test) : null;

      setDefaultTags({
        recording: {
          id: recording.id,
          title: recording.title,
          url: recording.url,
          userId: recording.user?.id,
          workspace: recording?.workspace,
          metadata: recording.metadata && {
            testEnvironment,
          },
        },
        session: { userId, userEmail },
      });
    }
  }, [recording, userId, userEmail, userLoading]);

  if (unsupportedTarget) {
    return <UnsupportedTarget />;
  }

  if (!loadingFinished) {
    return processing ? <DevToolsProcessingScreen /> : <DevToolsDynamicLoadingMessage />;
  }

  return <DevToolsLayout apiKey={apiKey ?? null} showCommandPalette={showCommandPalette} />;
}

// _DevTools re-renders whenever the user, the recording or the loading state changes, e.g.
// after a nag is dismissed. Memoizing the layout keeps those updates from re-rendering every
// component in the app.
const DevToolsLayout = React.memo(function DevToolsLayout({
  apiKey,
  showCommandPalette,
}: {
  apiKey: string | null;
  showCommandPalette: boolean;
}) {
  const quickOpenEnabled = useAppSelector(getQuickOpenEnabled);

  return (
    <SessionContextAdapter apiKey={apiKey}>
      <SupportContextRoot>
        <SourcesContextAdapter>
          <FocusContextReduxAdapter>
            <PointsContextRoot>
              <TimelineContextAdapter>
                <NodePickerContextRoot>
                  <TestSuiteContextRoot>
                    <SelectedFrameContextRoot
                      SelectedFrameContextAdapter={SelectedFrameContextAdapter}
                    >
                      <TerminalContextAdapter>
                        <InspectorContextReduxAdapter>
                          <ExpandablesContextRoot>
                            <LayoutContextAdapter>
                              <KeyModifiers>
                                <RecordingDocumentTitle />
                                <Header />
                                <Body />
                                {showCommandPalette ? <CommandPaletteModal /> : null}
                                {quickOpenEnabled ? <QuickOpenModal /> : null}
                                <KeyboardShortcuts />
                              </KeyModifiers>
                            </LayoutContextAdapter>
                          </ExpandablesContextRoot>
                        </InspectorContextReduxAdapter>
                      </TerminalContextAdapter>
                    </SelectedFrameContextRoot>
                  </TestSuiteContextRoot>
                </NodePickerContextRoot>
              </TimelineContextAdapter>
            </PointsContextRoot>
          </FocusContextReduxAdapter>
        </SourcesContextAdapter>
      </SupportContextRoot>
    </SessionContextAdapter>
  );
});

const connector = connect(
  (state: UIState) => ({
    loadingFinished: selectors.getLoadingFinished(state),
    sessionId: selectors.getSessionId(state),
    showCommandPalette: selectors.getShowCommandPalette(state),
  }),
  {
    createSocket,
  }
);
type PropsFromRedux = ConnectedProps<typeof connector>;
const ConnectedDevTools = connector(_DevTools);

export default ConnectedDevTools;
