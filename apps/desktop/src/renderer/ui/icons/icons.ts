import KimiTabNewRight from '~icons/kimi/tab-new-right';
import RawKimiTabNewRight from '~icons/kimi/tab-new-right?raw';
import KimiTabCloseOthers from '~icons/kimi/tab-close-others';
import RawKimiTabCloseOthers from '~icons/kimi/tab-close-others?raw';
import KimiTabCloseRight from '~icons/kimi/tab-close-right';
import RawKimiTabCloseRight from '~icons/kimi/tab-close-right?raw';
import RiVolumeMuteLine from '~icons/ri/volume-mute-line';
import RiVolumeUpLine from '~icons/ri/volume-up-line';
import RawVolumeMuteLine from '~icons/ri/volume-mute-line?raw';
import RawVolumeUpLine from '~icons/ri/volume-up-line?raw';

import type { Component } from 'vue';
import { PROJECT_ICONS, type ProjectIconName } from './projectIcons';
import { SIZE_PX, type IconSize } from '../iconResolver';


import KimiAdd from '~icons/kimi/add';
import KimiAddConversation from '~icons/kimi/add-conversation';
import KimiArchive from '~icons/kimi/archive';
import KimiBrowser from '~icons/kimi/browser';
import KimiAt from '~icons/kimi/at';
import KimiArrowDown from '~icons/kimi/arrow-down';
import KimiArrowLeft from '~icons/kimi/arrow-left';
import KimiArrowRight from '~icons/kimi/arrow-right';
import KimiArrowUp from '~icons/kimi/arrow-up';
import KimiCheck from '~icons/kimi/check';
import KimiCheckCheck from '~icons/kimi/check-check';
import KimiChevronDown from '~icons/kimi/chevron-down';
import KimiChevronRight from '~icons/kimi/chevron-right';
import KimiChevronUp from '~icons/kimi/chevron-up';
import KimiCircleCheck from '~icons/kimi/circle-check';
import KimiCircleCheckFilled from '~icons/kimi/circle-check-filled';
import KimiCircleEmpty from '~icons/kimi/circle-empty';
import KimiKeyArrowDown from '~icons/kimi/key-arrow-down';
import KimiKeyArrowLeft from '~icons/kimi/key-arrow-left';
import KimiKeyArrowRight from '~icons/kimi/key-arrow-right';
import KimiKeyArrowUp from '~icons/kimi/key-arrow-up';
import KimiKeyBackspace from '~icons/kimi/key-backspace';
import KimiKeyCommand from '~icons/kimi/key-command';
import KimiKeyControl from '~icons/kimi/key-control';
import KimiKeyEnter from '~icons/kimi/key-enter';
import KimiKeyOption from '~icons/kimi/key-option';
import KimiKeyPlus from '~icons/kimi/key-plus';
import KimiKeyShift from '~icons/kimi/key-shift';
import KimiKeyTab from '~icons/kimi/key-tab';
import KimiCheckboxChecked from '~icons/kimi/checkbox-checked';
import KimiClock from '~icons/kimi/clock';
import KimiClose from '~icons/kimi/close';
import KimiCloseFilled from '~icons/kimi/close-filled';
import KimiCollapse from '~icons/kimi/collapse';
import KimiComment from '~icons/kimi/comment';
import KimiCopy from '~icons/kimi/copy';
import KimiDarkMode from '~icons/kimi/dark-mode';
import KimiDownload from '~icons/kimi/download';
import KimiEdit from '~icons/kimi/edit';
import KimiExpand from '~icons/kimi/expand';
import KimiExternalLink from '~icons/kimi/external-link';
import KimiFile from '~icons/kimi/file';
import KimiFileText from '~icons/kimi/file-text';
import KimiFolder from '~icons/kimi/folder';
import KimiFolderJump from '~icons/kimi/folder-jump';
import KimiFolderOpen from '~icons/kimi/folder-open';
import KimiFolderTree from '~icons/kimi/folder-tree';
import KimiGenTitle from '~icons/kimi/gen-title';
import KimiAddFolder from '~icons/kimi/folder-plus';
import KimiFollowSystem from '~icons/kimi/follow-system';
import KimiFullAccess from '~icons/kimi/full-access';
import KimiGlobe from '~icons/kimi/globe';
import KimiGrip from '~icons/kimi/grip';
import KimiHand from '~icons/kimi/hand';
import KimiHistogram from '~icons/kimi/histogram';
import KimiImage from '~icons/kimi/image';
import KimiImageFailed from '~icons/kimi/image-failed';
import KimiExclamation from '~icons/kimi/exclamation';
import KimiBan from '~icons/kimi/ban';
import KimiInfo from '~icons/kimi/info';
import KimiKeyboard from '~icons/kimi/keyboard';
import KimiLeftBar from '~icons/kimi/left-panel';
import KimiLeftPanelExpand from '~icons/kimi/left-panel-expand';
import KimiRightPanel from '~icons/kimi/right-panel';
import KimiRightPanelExpand from '~icons/kimi/right-panel-expand';
import KimiLightMode from '~icons/kimi/light-mode';
import KimiHook from '~icons/kimi/hook';
import KimiLink from '~icons/kimi/link';
import KimiList from '~icons/kimi/list';
import KimiMail from '~icons/kimi/mail';
import KimiMcp from '~icons/kimi/mcp';
import KimiPlugin from '~icons/kimi/plugin';
import KimiSkill from '~icons/kimi/skill';
import KimiSessionInfo from '~icons/kimi/session-info';
import KimiMinus from '~icons/kimi/minus';
import KimiMicroscope from '~icons/kimi/microscope';
import KimiModel from '~icons/kimi/model';
import KimiMore from '~icons/kimi/more';
import KimiMusic from '~icons/kimi/music';
import KimiPause from '~icons/kimi/pause';
import KimiPencil from '~icons/kimi/pencil';
import KimiPlay from '~icons/kimi/play';
import KimiPower from '~icons/kimi/power';
import KimiQuestion from '~icons/kimi/question';
import KimiRefresh from '~icons/kimi/refresh';
import KimiBrowserPointer from '~icons/kimi/browser-pointer';
import KimiRobot from '~icons/kimi/robot';
import KimiMark from '~icons/kimi/kimi';
import KimiScreenshot from '~icons/kimi/screenshot';
import KimiSearch from '~icons/kimi/search';
import KimiSend from '~icons/kimi/send';
import KimiSetting from '~icons/kimi/setting';
import KimiShieldQuestion from '~icons/kimi/shield-question';
import KimiSideChat from '~icons/kimi/side-chat';
import KimiSignIn from '~icons/kimi/sign-in';
import KimiSignOut from '~icons/kimi/sign-out';
import KimiSliders from '~icons/kimi/sliders';
import KimiStop from '~icons/kimi/stop';
import KimiTarget from '~icons/kimi/target';
import KimiTask from '~icons/kimi/task';
import KimiTerminal from '~icons/kimi/terminal';
import KimiServer from '~icons/kimi/server';
import KimiThinking from '~icons/kimi/thinking';
import KimiTodo from '~icons/kimi/todo';
import KimiTranslate from '~icons/kimi/translate';
import KimiTrash from '~icons/kimi/trash';
import KimiUndo from '~icons/kimi/undo';
import KimiUser from '~icons/kimi/user';
import KimiViewSwitch from '~icons/kimi/view-switch';
import KimiBox from '~icons/kimi/box';
import KimiChatBubble from '~icons/kimi/chat-bubble';
import KimiExternalArrow from '~icons/kimi/external-arrow';
import KimiExternalLinkFilled from '~icons/kimi/external-link-filled';
import KimiGitBranch from '~icons/kimi/git-branch';
import KimiGridFilled from '~icons/kimi/grid-filled';
import KimiHotkey from '~icons/kimi/hotkey';
import KimiMobileFilled from '~icons/kimi/mobile-filled';
import KimiMonitor from '~icons/kimi/monitor';
import KimiSlidersFilled from '~icons/kimi/sliders-filled';
import KimiUserFilled from '~icons/kimi/user-filled';
import KimiWand from '~icons/kimi/wand';
import KimiWarning from '~icons/kimi/warning';

import TablerPointer from '~icons/tabler/pointer';
import TablerMapPin from '~icons/tabler/map-pin';
import TablerCamera from '~icons/tabler/camera';
import TablerMicrophone from '~icons/tabler/microphone';
import TablerBell from '~icons/tabler/bell';
import TablerSquareX from '~icons/tabler/square-x';
import TablerLinkOff from '~icons/tabler/link-off';
import TablerCopyX from '~icons/tabler/copy-x';
import TablerFileSymlink from '~icons/tabler/file-symlink';
import TablerFileDiff from '~icons/tabler/file-diff';
import TablerFolderSymlink from '~icons/tabler/folder-symlink';

import TablerAdjustmentsHorizontal from '~icons/tabler/adjustments-horizontal';
import TablerArrowForwardUp from '~icons/tabler/arrow-forward-up';
import TablerArrowUpRight from '~icons/tabler/arrow-up-right';
import TablerBlur from '~icons/tabler/blur';
import TablerChevronLeft from '~icons/tabler/chevron-left';
import TablerCircle from '~icons/tabler/circle';
import TablerCircleCheck from '~icons/tabler/circle-check';
import TablerCircleDashed from '~icons/tabler/circle-dashed';
import TablerDeviceDesktop from '~icons/tabler/device-desktop';
import TablerDeviceMobile from '~icons/tabler/device-mobile';
import TablerDeviceMobileRotated from '~icons/tabler/device-mobile-rotated';
import TablerEraser from '~icons/tabler/eraser';
import TablerFlask from '~icons/tabler/flask';
import TablerGridDots from '~icons/tabler/grid-dots';
import TablerHighlight from '~icons/tabler/highlight';
import TablerHistory from '~icons/tabler/history';
import TablerLine from '~icons/tabler/line';
import TablerPaperclip from '~icons/tabler/paperclip';
import TablerPictureInPicture from '~icons/tabler/picture-in-picture';
import TablerPrinter from '~icons/tabler/printer';
import TablerSquare from '~icons/tabler/square';
import TablerTextWrap from '~icons/tabler/text-wrap';
import TablerTextWrapDisabled from '~icons/tabler/text-wrap-disabled';
import TablerTypography from '~icons/tabler/typography';
import TablerListNumbers from '~icons/tabler/list-numbers';
import TablerZoomScan from '~icons/tabler/zoom-scan';
import TablerCrosshair from '~icons/tabler/crosshair';
import TablerTower from '~icons/tabler/tower';
import TablerBlocks from '~icons/tabler/blocks';
import TablerDatabase from '~icons/tabler/database';
import TablerLayoutGrid from '~icons/tabler/layout-grid';
import TablerLayoutKanban from '~icons/tabler/layout-kanban';
import TablerActivity from '~icons/tabler/activity';
import TablerCreditCard from '~icons/tabler/credit-card';
import TablerMessageCircle from '~icons/tabler/message-circle';
import TablerGitCommit from '~icons/tabler/git-commit';
import TablerAlertCircle from '~icons/tabler/alert-circle';
import TablerStack2 from '~icons/tabler/stack-2';
import TablerUsers from '~icons/tabler/users';
import TablerShield from '~icons/tabler/shield';
import TablerShieldCheck from '~icons/tabler/shield-check';
import TablerBook from '~icons/tabler/book';
import TablerBook2 from '~icons/tabler/book-2';
import TablerCpu from '~icons/tabler/cpu';
import TablerChartBar from '~icons/tabler/chart-bar';
import TablerTrendingUp from '~icons/tabler/trending-up';
import TablerCalendar from '~icons/tabler/calendar';
import TablerPackage from '~icons/tabler/package';
import TablerBug from '~icons/tabler/bug';
import TablerCloud from '~icons/tabler/cloud';
import TablerFilter from '~icons/tabler/filter';
import TablerBookmark from '~icons/tabler/bookmark';
import TablerTag from '~icons/tabler/tag';
import TablerLock from '~icons/tabler/lock';
import TablerKey from '~icons/tabler/key';
import TablerHome from '~icons/tabler/home';
import TablerInbox from '~icons/tabler/inbox';
import TablerHeart from '~icons/tabler/heart';
import TablerFlame from '~icons/tabler/flame';
import TablerRocket from '~icons/tabler/rocket';
import TablerCompass from '~icons/tabler/compass';

import RiBracesLine from '~icons/ri/braces-line';
import RiCalendarCloseLine from '~icons/ri/calendar-close-line';
import RiCalendarScheduleLine from '~icons/ri/calendar-schedule-line';
import RiCalendarTodoLine from '~icons/ri/calendar-todo-line';
import RiCodeLine from '~icons/ri/code-line';
import RiEmotionLine from '~icons/ri/emotion-line';
import RiEyeLine from '~icons/ri/eye-line';
import RiEyeOffLine from '~icons/ri/eye-off-line';
import RiFileAddLine from '~icons/ri/file-add-line';
import RiFlashlightLine from '~icons/ri/flashlight-line';
import RiSparklingLine from '~icons/ri/sparkling-line';
import RiFolderFill from '~icons/ri/folder-fill';
import RiGitBranchLine from '~icons/ri/git-branch-line';
import RiGitForkLine from '~icons/ri/git-fork-line';
import KimiGitBranchCloud from '~icons/kimi/git-branch-cloud';
import KimiGitForkCloud from '~icons/kimi/git-fork-cloud';
import KimiGitForkOff from '~icons/kimi/git-fork-off';
import RiGitMergeLine from '~icons/ri/git-merge-line';
import RiGitPullRequestLine from '~icons/ri/git-pull-request-line';
import RiNodeTree from '~icons/ri/node-tree';
import RiPushpinLine from '~icons/ri/pushpin-line';
import RiSortDesc from '~icons/ri/sort-desc';
import RiStarFill from '~icons/ri/star-fill';
import RiStarLine from '~icons/ri/star-line';
import RiToolsLine from '~icons/ri/tools-line';
import RiUnpinLine from '~icons/ri/unpin-line';

import FtTypescript from '~icons/material-icon-theme/typescript';
import FtJavascript from '~icons/material-icon-theme/javascript';
import FtVue from '~icons/material-icon-theme/vue';
import FtSvelte from '~icons/material-icon-theme/svelte';
import FtAstro from '~icons/material-icon-theme/astro';
import FtPython from '~icons/material-icon-theme/python';
import FtRuby from '~icons/material-icon-theme/ruby';
import FtGo from '~icons/material-icon-theme/go';
import FtRust from '~icons/material-icon-theme/rust';
import FtJava from '~icons/material-icon-theme/java';
import FtJar from '~icons/material-icon-theme/jar';
import FtKotlin from '~icons/material-icon-theme/kotlin';
import FtScala from '~icons/material-icon-theme/scala';
import FtSwift from '~icons/material-icon-theme/swift';
import FtC from '~icons/material-icon-theme/c';
import FtH from '~icons/material-icon-theme/h';
import FtCpp from '~icons/material-icon-theme/cpp';
import FtCsharp from '~icons/material-icon-theme/csharp';
import FtPhp from '~icons/material-icon-theme/php';
import FtConsole from '~icons/material-icon-theme/console';
import FtPowershell from '~icons/material-icon-theme/powershell';
import FtCommand from '~icons/material-icon-theme/command';
import FtDatabase from '~icons/material-icon-theme/database';
import FtGraphql from '~icons/material-icon-theme/graphql';
import FtPrisma from '~icons/material-icon-theme/prisma';
import FtHtml from '~icons/material-icon-theme/html';
import FtXml from '~icons/material-icon-theme/xml';
import FtSvg from '~icons/material-icon-theme/svg';
import FtCss from '~icons/material-icon-theme/css';
import FtSass from '~icons/material-icon-theme/sass';
import FtLess from '~icons/material-icon-theme/less';
import FtJson from '~icons/material-icon-theme/json';
import FtYaml from '~icons/material-icon-theme/yaml';
import FtToml from '~icons/material-icon-theme/toml';
import FtEditorconfig from '~icons/material-icon-theme/editorconfig';
import FtMarkdown from '~icons/material-icon-theme/markdown';
import FtMdx from '~icons/material-icon-theme/mdx';
import FtLua from '~icons/material-icon-theme/lua';
import FtR from '~icons/material-icon-theme/r';
import FtDart from '~icons/material-icon-theme/dart';
import FtZig from '~icons/material-icon-theme/zig';
import FtMakefile from '~icons/material-icon-theme/makefile';
import FtCmake from '~icons/material-icon-theme/cmake';
import FtDiff from '~icons/material-icon-theme/diff';
import FtProto from '~icons/material-icon-theme/proto';
import FtFile from '~icons/material-icon-theme/document';
import FtLog from '~icons/material-icon-theme/log';
import FtPdf from '~icons/material-icon-theme/pdf';
import FtImage from '~icons/material-icon-theme/image';
import FtAudio from '~icons/material-icon-theme/audio';
import FtVideo from '~icons/material-icon-theme/video';
import FtZip from '~icons/material-icon-theme/zip';
import FtFont from '~icons/material-icon-theme/font';
import FtExe from '~icons/material-icon-theme/exe';
import FtDll from '~icons/material-icon-theme/dll';
import FtNpm from '~icons/material-icon-theme/npm';
import FtPnpm from '~icons/material-icon-theme/pnpm';
import FtYarn from '~icons/material-icon-theme/yarn';
import FtDocker from '~icons/material-icon-theme/docker';
import FtGit from '~icons/material-icon-theme/git';
import FtReadme from '~icons/material-icon-theme/readme';
import FtLicense from '~icons/material-icon-theme/license';
import FtTsconfig from '~icons/material-icon-theme/tsconfig';
import FtJsconfig from '~icons/material-icon-theme/jsconfig';
import FtEslint from '~icons/material-icon-theme/eslint';
import FtPrettier from '~icons/material-icon-theme/prettier';
import FtVite from '~icons/material-icon-theme/vite';
import FtVitest from '~icons/material-icon-theme/vitest';
import FtWebpack from '~icons/material-icon-theme/webpack';

import RawTablerSquareX from '~icons/tabler/square-x?raw';
import RawTablerLinkOff from '~icons/tabler/link-off?raw';
import RawTablerCopyX from '~icons/tabler/copy-x?raw';
import RawTablerFileSymlink from '~icons/tabler/file-symlink?raw';
import RawTablerFileDiff from '~icons/tabler/file-diff?raw';
import RawTablerFolderSymlink from '~icons/tabler/folder-symlink?raw';

import RawKimiAdd from '~icons/kimi/add?raw';
import RawKimiAddConversation from '~icons/kimi/add-conversation?raw';
import RawKimiArchive from '~icons/kimi/archive?raw';
import RawKimiBrowser from '~icons/kimi/browser?raw';
import RawKimiAt from '~icons/kimi/at?raw';
import RawKimiArrowDown from '~icons/kimi/arrow-down?raw';
import RawKimiArrowLeft from '~icons/kimi/arrow-left?raw';
import RawKimiArrowRight from '~icons/kimi/arrow-right?raw';
import RawKimiArrowUp from '~icons/kimi/arrow-up?raw';
import RawKimiCheck from '~icons/kimi/check?raw';
import RawKimiCheckCheck from '~icons/kimi/check-check?raw';
import RawKimiChevronDown from '~icons/kimi/chevron-down?raw';
import RawKimiChevronRight from '~icons/kimi/chevron-right?raw';
import RawKimiChevronUp from '~icons/kimi/chevron-up?raw';
import RawKimiCircleCheck from '~icons/kimi/circle-check?raw';
import RawKimiCircleCheckFilled from '~icons/kimi/circle-check-filled?raw';
import RawKimiCircleEmpty from '~icons/kimi/circle-empty?raw';
import RawKimiKeyArrowDown from '~icons/kimi/key-arrow-down?raw';
import RawKimiKeyArrowLeft from '~icons/kimi/key-arrow-left?raw';
import RawKimiKeyArrowRight from '~icons/kimi/key-arrow-right?raw';
import RawKimiKeyArrowUp from '~icons/kimi/key-arrow-up?raw';
import RawKimiKeyBackspace from '~icons/kimi/key-backspace?raw';
import RawKimiKeyCommand from '~icons/kimi/key-command?raw';
import RawKimiKeyControl from '~icons/kimi/key-control?raw';
import RawKimiKeyEnter from '~icons/kimi/key-enter?raw';
import RawKimiKeyOption from '~icons/kimi/key-option?raw';
import RawKimiKeyPlus from '~icons/kimi/key-plus?raw';
import RawKimiKeyShift from '~icons/kimi/key-shift?raw';
import RawKimiKeyTab from '~icons/kimi/key-tab?raw';
import RawKimiCheckboxChecked from '~icons/kimi/checkbox-checked?raw';
import RawKimiClock from '~icons/kimi/clock?raw';
import RawKimiClose from '~icons/kimi/close?raw';
import RawKimiCloseFilled from '~icons/kimi/close-filled?raw';
import RawKimiCollapse from '~icons/kimi/collapse?raw';
import RawKimiComment from '~icons/kimi/comment?raw';
import RawKimiCopy from '~icons/kimi/copy?raw';
import RawKimiDarkMode from '~icons/kimi/dark-mode?raw';
import RawKimiDownload from '~icons/kimi/download?raw';
import RawKimiEdit from '~icons/kimi/edit?raw';
import RawKimiExpand from '~icons/kimi/expand?raw';
import RawKimiExternalLink from '~icons/kimi/external-link?raw';
import RawKimiFile from '~icons/kimi/file?raw';
import RawKimiFileText from '~icons/kimi/file-text?raw';
import RawKimiFolder from '~icons/kimi/folder?raw';
import RawKimiFolderJump from '~icons/kimi/folder-jump?raw';
import RawKimiFolderOpen from '~icons/kimi/folder-open?raw';
import RawKimiFolderTree from '~icons/kimi/folder-tree?raw';
import RawKimiGenTitle from '~icons/kimi/gen-title?raw';
import RawKimiAddFolder from '~icons/kimi/folder-plus?raw';
import RawKimiFollowSystem from '~icons/kimi/follow-system?raw';
import RawKimiFullAccess from '~icons/kimi/full-access?raw';
import RawKimiGlobe from '~icons/kimi/globe?raw';
import RawKimiGrip from '~icons/kimi/grip?raw';
import RawKimiHand from '~icons/kimi/hand?raw';
import RawKimiHistogram from '~icons/kimi/histogram?raw';
import RawKimiImage from '~icons/kimi/image?raw';
import RawKimiImageFailed from '~icons/kimi/image-failed?raw';
import RawKimiExclamation from '~icons/kimi/exclamation?raw';
import RawKimiBan from '~icons/kimi/ban?raw';
import RawKimiInfo from '~icons/kimi/info?raw';
import RawKimiKeyboard from '~icons/kimi/keyboard?raw';
import RawKimiLeftBar from '~icons/kimi/left-panel?raw';
import RawKimiLeftPanelExpand from '~icons/kimi/left-panel-expand?raw';
import RawKimiRightPanel from '~icons/kimi/right-panel?raw';
import RawKimiRightPanelExpand from '~icons/kimi/right-panel-expand?raw';
import RawKimiLightMode from '~icons/kimi/light-mode?raw';
import RawKimiHook from '~icons/kimi/hook?raw';
import RawKimiLink from '~icons/kimi/link?raw';
import RawKimiList from '~icons/kimi/list?raw';
import RawKimiMail from '~icons/kimi/mail?raw';
import RawKimiMcp from '~icons/kimi/mcp?raw';
import RawKimiPlugin from '~icons/kimi/plugin?raw';
import RawKimiSkill from '~icons/kimi/skill?raw';
import RawKimiSessionInfo from '~icons/kimi/session-info?raw';
import RawKimiMinus from '~icons/kimi/minus?raw';
import RawKimiMicroscope from '~icons/kimi/microscope?raw';
import RawKimiModel from '~icons/kimi/model?raw';
import RawKimiMore from '~icons/kimi/more?raw';
import RawKimiMusic from '~icons/kimi/music?raw';
import RawKimiPause from '~icons/kimi/pause?raw';
import RawKimiPencil from '~icons/kimi/pencil?raw';
import RawKimiPlay from '~icons/kimi/play?raw';
import RawKimiPower from '~icons/kimi/power?raw';
import RawKimiQuestion from '~icons/kimi/question?raw';
import RawKimiRefresh from '~icons/kimi/refresh?raw';
import RawKimiBrowserPointer from '~icons/kimi/browser-pointer?raw';
import RawKimiRobot from '~icons/kimi/robot?raw';
import RawKimiMark from '~icons/kimi/kimi?raw';
import RawKimiScreenshot from '~icons/kimi/screenshot?raw';
import RawKimiSearch from '~icons/kimi/search?raw';
import RawKimiSend from '~icons/kimi/send?raw';
import RawKimiSetting from '~icons/kimi/setting?raw';
import RawKimiShieldQuestion from '~icons/kimi/shield-question?raw';
import RawKimiSideChat from '~icons/kimi/side-chat?raw';
import RawKimiSignIn from '~icons/kimi/sign-in?raw';
import RawKimiSignOut from '~icons/kimi/sign-out?raw';
import RawKimiSliders from '~icons/kimi/sliders?raw';
import RawKimiStop from '~icons/kimi/stop?raw';
import RawKimiTarget from '~icons/kimi/target?raw';
import RawKimiTask from '~icons/kimi/task?raw';
import RawKimiTerminal from '~icons/kimi/terminal?raw';
import RawKimiServer from '~icons/kimi/server?raw';
import RawKimiThinking from '~icons/kimi/thinking?raw';
import RawKimiTodo from '~icons/kimi/todo?raw';
import RawKimiTranslate from '~icons/kimi/translate?raw';
import RawKimiTrash from '~icons/kimi/trash?raw';
import RawKimiUndo from '~icons/kimi/undo?raw';
import RawKimiUser from '~icons/kimi/user?raw';
import RawKimiViewSwitch from '~icons/kimi/view-switch?raw';
import RawKimiBox from '~icons/kimi/box?raw';
import RawKimiChatBubble from '~icons/kimi/chat-bubble?raw';
import RawKimiExternalArrow from '~icons/kimi/external-arrow?raw';
import RawKimiExternalLinkFilled from '~icons/kimi/external-link-filled?raw';
import RawKimiGitBranch from '~icons/kimi/git-branch?raw';
import RawKimiGridFilled from '~icons/kimi/grid-filled?raw';
import RawKimiHotkey from '~icons/kimi/hotkey?raw';
import RawKimiMobileFilled from '~icons/kimi/mobile-filled?raw';
import RawKimiMonitor from '~icons/kimi/monitor?raw';
import RawKimiSlidersFilled from '~icons/kimi/sliders-filled?raw';
import RawKimiUserFilled from '~icons/kimi/user-filled?raw';
import RawKimiWand from '~icons/kimi/wand?raw';
import RawKimiWarning from '~icons/kimi/warning?raw';

import RawTablerPointer from '~icons/tabler/pointer?raw';
import RawTablerMapPin from '~icons/tabler/map-pin?raw';
import RawTablerCamera from '~icons/tabler/camera?raw';
import RawTablerMicrophone from '~icons/tabler/microphone?raw';
import RawTablerBell from '~icons/tabler/bell?raw';
import RawTablerAdjustmentsHorizontal from '~icons/tabler/adjustments-horizontal?raw';
import RawTablerArrowForwardUp from '~icons/tabler/arrow-forward-up?raw';
import RawTablerArrowUpRight from '~icons/tabler/arrow-up-right?raw';
import RawTablerBlur from '~icons/tabler/blur?raw';
import RawTablerChevronLeft from '~icons/tabler/chevron-left?raw';
import RawTablerCircle from '~icons/tabler/circle?raw';
import RawTablerCircleCheck from '~icons/tabler/circle-check?raw';
import RawTablerCircleDashed from '~icons/tabler/circle-dashed?raw';
import RawTablerDeviceDesktop from '~icons/tabler/device-desktop?raw';
import RawTablerDeviceMobile from '~icons/tabler/device-mobile?raw';
import RawTablerDeviceMobileRotated from '~icons/tabler/device-mobile-rotated?raw';
import RawTablerEraser from '~icons/tabler/eraser?raw';
import RawTablerFlask from '~icons/tabler/flask?raw';
import RawTablerGridDots from '~icons/tabler/grid-dots?raw';
import RawTablerHighlight from '~icons/tabler/highlight?raw';
import RawTablerHistory from '~icons/tabler/history?raw';
import RawTablerLine from '~icons/tabler/line?raw';
import RawTablerPaperclip from '~icons/tabler/paperclip?raw';
import RawTablerPictureInPicture from '~icons/tabler/picture-in-picture?raw';
import RawTablerPrinter from '~icons/tabler/printer?raw';
import RawTablerSquare from '~icons/tabler/square?raw';
import RawTablerTextWrap from '~icons/tabler/text-wrap?raw';
import RawTablerTextWrapDisabled from '~icons/tabler/text-wrap-disabled?raw';
import RawTablerTypography from '~icons/tabler/typography?raw';
import RawTablerListNumbers from '~icons/tabler/list-numbers?raw';
import RawTablerZoomScan from '~icons/tabler/zoom-scan?raw';
import RawTablerCrosshair from '~icons/tabler/crosshair?raw';
import RawTablerTower from '~icons/tabler/tower?raw';
import RawTablerBlocks from '~icons/tabler/blocks?raw';
import RawTablerDatabase from '~icons/tabler/database?raw';
import RawTablerLayoutGrid from '~icons/tabler/layout-grid?raw';
import RawTablerLayoutKanban from '~icons/tabler/layout-kanban?raw';
import RawTablerActivity from '~icons/tabler/activity?raw';
import RawTablerCreditCard from '~icons/tabler/credit-card?raw';
import RawTablerMessageCircle from '~icons/tabler/message-circle?raw';
import RawTablerGitCommit from '~icons/tabler/git-commit?raw';
import RawTablerAlertCircle from '~icons/tabler/alert-circle?raw';
import RawTablerStack2 from '~icons/tabler/stack-2?raw';
import RawTablerUsers from '~icons/tabler/users?raw';
import RawTablerShield from '~icons/tabler/shield?raw';
import RawTablerShieldCheck from '~icons/tabler/shield-check?raw';
import RawTablerBook from '~icons/tabler/book?raw';
import RawTablerBook2 from '~icons/tabler/book-2?raw';
import RawTablerCpu from '~icons/tabler/cpu?raw';
import RawTablerChartBar from '~icons/tabler/chart-bar?raw';
import RawTablerTrendingUp from '~icons/tabler/trending-up?raw';
import RawTablerCalendar from '~icons/tabler/calendar?raw';
import RawTablerPackage from '~icons/tabler/package?raw';
import RawTablerBug from '~icons/tabler/bug?raw';
import RawTablerCloud from '~icons/tabler/cloud?raw';
import RawTablerFilter from '~icons/tabler/filter?raw';
import RawTablerBookmark from '~icons/tabler/bookmark?raw';
import RawTablerTag from '~icons/tabler/tag?raw';
import RawTablerLock from '~icons/tabler/lock?raw';
import RawTablerKey from '~icons/tabler/key?raw';
import RawTablerHome from '~icons/tabler/home?raw';
import RawTablerInbox from '~icons/tabler/inbox?raw';
import RawTablerHeart from '~icons/tabler/heart?raw';
import RawTablerFlame from '~icons/tabler/flame?raw';
import RawTablerRocket from '~icons/tabler/rocket?raw';
import RawTablerCompass from '~icons/tabler/compass?raw';

import RawBracesLine from '~icons/ri/braces-line?raw';
import RawCalendarCloseLine from '~icons/ri/calendar-close-line?raw';
import RawCalendarScheduleLine from '~icons/ri/calendar-schedule-line?raw';
import RawCalendarTodoLine from '~icons/ri/calendar-todo-line?raw';
import RawCodeLine from '~icons/ri/code-line?raw';
import RawEmotionLine from '~icons/ri/emotion-line?raw';
import RawEyeLine from '~icons/ri/eye-line?raw';
import RawEyeOffLine from '~icons/ri/eye-off-line?raw';
import RawFileAddLine from '~icons/ri/file-add-line?raw';
import RawFlashlightLine from '~icons/ri/flashlight-line?raw';
import RawSparklingLine from '~icons/ri/sparkling-line?raw';
import RawFolderFill from '~icons/ri/folder-fill?raw';
import RawGitBranchLine from '~icons/ri/git-branch-line?raw';
import RawGitForkLine from '~icons/ri/git-fork-line?raw';
import RawKimiGitBranchCloud from '~icons/kimi/git-branch-cloud?raw';
import RawKimiGitForkCloud from '~icons/kimi/git-fork-cloud?raw';
import RawKimiGitForkOff from '~icons/kimi/git-fork-off?raw';
import RawGitMergeLine from '~icons/ri/git-merge-line?raw';
import RawGitPullRequestLine from '~icons/ri/git-pull-request-line?raw';
import RawNodeTree from '~icons/ri/node-tree?raw';
import RawPushpinLine from '~icons/ri/pushpin-line?raw';
import RawSortDesc from '~icons/ri/sort-desc?raw';
import RawStarFill from '~icons/ri/star-fill?raw';
import RawStarLine from '~icons/ri/star-line?raw';
import RawToolsLine from '~icons/ri/tools-line?raw';
import RawUnpinLine from '~icons/ri/unpin-line?raw';

import RawFtTypescript from '~icons/material-icon-theme/typescript?raw';
import RawFtJavascript from '~icons/material-icon-theme/javascript?raw';
import RawFtVue from '~icons/material-icon-theme/vue?raw';
import RawFtSvelte from '~icons/material-icon-theme/svelte?raw';
import RawFtAstro from '~icons/material-icon-theme/astro?raw';
import RawFtPython from '~icons/material-icon-theme/python?raw';
import RawFtRuby from '~icons/material-icon-theme/ruby?raw';
import RawFtGo from '~icons/material-icon-theme/go?raw';
import RawFtRust from '~icons/material-icon-theme/rust?raw';
import RawFtJava from '~icons/material-icon-theme/java?raw';
import RawFtJar from '~icons/material-icon-theme/jar?raw';
import RawFtKotlin from '~icons/material-icon-theme/kotlin?raw';
import RawFtScala from '~icons/material-icon-theme/scala?raw';
import RawFtSwift from '~icons/material-icon-theme/swift?raw';
import RawFtC from '~icons/material-icon-theme/c?raw';
import RawFtH from '~icons/material-icon-theme/h?raw';
import RawFtCpp from '~icons/material-icon-theme/cpp?raw';
import RawFtCsharp from '~icons/material-icon-theme/csharp?raw';
import RawFtPhp from '~icons/material-icon-theme/php?raw';
import RawFtConsole from '~icons/material-icon-theme/console?raw';
import RawFtPowershell from '~icons/material-icon-theme/powershell?raw';
import RawFtCommand from '~icons/material-icon-theme/command?raw';
import RawFtDatabase from '~icons/material-icon-theme/database?raw';
import RawFtGraphql from '~icons/material-icon-theme/graphql?raw';
import RawFtPrisma from '~icons/material-icon-theme/prisma?raw';
import RawFtHtml from '~icons/material-icon-theme/html?raw';
import RawFtXml from '~icons/material-icon-theme/xml?raw';
import RawFtSvg from '~icons/material-icon-theme/svg?raw';
import RawFtCss from '~icons/material-icon-theme/css?raw';
import RawFtSass from '~icons/material-icon-theme/sass?raw';
import RawFtLess from '~icons/material-icon-theme/less?raw';
import RawFtJson from '~icons/material-icon-theme/json?raw';
import RawFtYaml from '~icons/material-icon-theme/yaml?raw';
import RawFtToml from '~icons/material-icon-theme/toml?raw';
import RawFtEditorconfig from '~icons/material-icon-theme/editorconfig?raw';
import RawFtMarkdown from '~icons/material-icon-theme/markdown?raw';
import RawFtMdx from '~icons/material-icon-theme/mdx?raw';
import RawFtLua from '~icons/material-icon-theme/lua?raw';
import RawFtR from '~icons/material-icon-theme/r?raw';
import RawFtDart from '~icons/material-icon-theme/dart?raw';
import RawFtZig from '~icons/material-icon-theme/zig?raw';
import RawFtMakefile from '~icons/material-icon-theme/makefile?raw';
import RawFtCmake from '~icons/material-icon-theme/cmake?raw';
import RawFtDiff from '~icons/material-icon-theme/diff?raw';
import RawFtProto from '~icons/material-icon-theme/proto?raw';
import RawFtFile from '~icons/material-icon-theme/document?raw';
import RawFtLog from '~icons/material-icon-theme/log?raw';
import RawFtPdf from '~icons/material-icon-theme/pdf?raw';
import RawFtImage from '~icons/material-icon-theme/image?raw';
import RawFtAudio from '~icons/material-icon-theme/audio?raw';
import RawFtVideo from '~icons/material-icon-theme/video?raw';
import RawFtZip from '~icons/material-icon-theme/zip?raw';
import RawFtFont from '~icons/material-icon-theme/font?raw';
import RawFtExe from '~icons/material-icon-theme/exe?raw';
import RawFtDll from '~icons/material-icon-theme/dll?raw';
import RawFtNpm from '~icons/material-icon-theme/npm?raw';
import RawFtPnpm from '~icons/material-icon-theme/pnpm?raw';
import RawFtYarn from '~icons/material-icon-theme/yarn?raw';
import RawFtDocker from '~icons/material-icon-theme/docker?raw';
import RawFtGit from '~icons/material-icon-theme/git?raw';
import RawFtReadme from '~icons/material-icon-theme/readme?raw';
import RawFtLicense from '~icons/material-icon-theme/license?raw';
import RawFtTsconfig from '~icons/material-icon-theme/tsconfig?raw';
import RawFtJsconfig from '~icons/material-icon-theme/jsconfig?raw';
import RawFtEslint from '~icons/material-icon-theme/eslint?raw';
import RawFtPrettier from '~icons/material-icon-theme/prettier?raw';
import RawFtVite from '~icons/material-icon-theme/vite?raw';
import RawFtVitest from '~icons/material-icon-theme/vitest?raw';
import RawFtWebpack from '~icons/material-icon-theme/webpack?raw';

export type BuiltinIconName =
  | 'volume-off'
  | 'volume'
  | 'plus'
  | 'chat-new'
  | 'calendar-close'
  | 'calendar-schedule'
  | 'calendar-todo'
  | 'tab-close-others'
  | 'tab-close-right'
  | 'tab-close'
  | 'tabs-close-all'
  | 'close'
  | 'close-filled'
  | 'check'
  | 'check-check'
  | 'circle-check'
  | 'circle-check-filled'
  | 'circle-empty'
  | 'key-arrow-down'
  | 'key-arrow-left'
  | 'key-arrow-right'
  | 'key-arrow-up'
  | 'key-backspace'
  | 'key-command'
  | 'key-control'
  | 'key-enter'
  | 'key-option'
  | 'key-plus'
  | 'key-shift'
  | 'key-tab'
  | 'checkbox-checked'
  | 'state-open'
  | 'state-done'
  | 'archive'
  | 'browser'
  | 'at'
  | 'pointer'
  | 'shape-square'
  | 'shape-circle'
  | 'line'
  | 'arrow-up-right'
  | 'highlight'
  | 'typography'
  | 'grid-dots'
  | 'blur'
  | 'eraser'
  | 'redo'
  | 'screenshot'
  | 'search'
  | 'session-info'
  | 'copy'
  | 'text-wrap'
  | 'text-wrap-disabled'
  | 'list-numbers'
  | 'refresh'
  | 'link'
  | 'external-link'
  | 'link-off'
  | 'pip'
  | 'download'
  | 'map-pin'
  | 'camera'
  | 'microphone'
  | 'bell'
  | 'printer'
  | 'zoom-scan'
  | 'crosshair'
  | 'history'
  | 'undo'
  | 'send'
  | 'image'
  | 'settings'
  | 'sliders'
  | 'light-mode'
  | 'dark-mode'
  | 'follow-system'
  | 'log-in'
  | 'log-out'
  | 'hand'
  | 'full-access'
  | 'shield-question'
  | 'side-chat'
  | 'chevron-down'
  | 'chevron-right'
  | 'chevron-left'
  | 'chevron-up'
  | 'arrow-up'
  | 'arrow-down'
  | 'arrow-right'
  | 'arrow-left'
  | 'minus'
  | 'microscope'
  | 'flask'
  | 'panel-collapse'
  | 'panel-collapse-right'
  | 'panel-expand'
  | 'panel-expand-right'
  | 'expand'
  | 'collapse'
  | 'list'
  | 'view-switch'
  | 'tree-view'
  | 'sort'
  | 'grip'
  | 'session-admin'
  | 'folder'
  | 'folder-closed'
  | 'folder-jump'
  | 'folder-plus'
  | 'folder-solid'
  | 'folder-tree'
  | 'folder-symlink'
  | 'file'
  | 'file-symlink'
  | 'file-diff'
  | 'file-text'
  | 'file-edit'
  | 'file-plus'
  | 'file-off'
  | 'attachment'
  | 'image-off'
  | 'eye'
  | 'eye-off'
  | 'code'
  | 'terminal'
  | 'server'
  | 'device-desktop'
  | 'device-mobile'
  | 'device-rotate'
  | 'pencil'
  | 'tool'
  | 'glob'
  | 'globe'
  | 'translate'
  | 'check-list'
  | 'mcp'
  | 'plugin'
  | 'skill'
  | 'hook'
  | 'blocks'
  | 'database'
  | 'layout-grid'
  | 'kanban'
  | 'bolt'
  | 'keyboard'
  | 'trash'
  | 'git-fork'
  | 'git-fork-cloud'
  | 'git-fork-off'
  | 'git-branch-cloud'
  | 'worktree-branch'
  | 'git-merge'
  | 'git-pull-request'
  | 'message'
  | 'mail'
  | 'user'
  | 'info'
  | 'exclamation'
  | 'ban'
  | 'help-circle'
  | 'alert-triangle'
  | 'clock'
  | 'tab-new-right'
  | 'browser-pointer'
  | 'robot'
  | 'kimi'
  | 'sparkles'
  | 'sparkling'
  | 'tower'
  | 'gen-title'
  | 'histogram'
  | 'music'
  | 'emoji'
  | 'target'
  | 'pause'
  | 'play'
  | 'power'
  | 'pin'
  | 'stop'
  | 'star'
  | 'star-outline'
  | 'unpin'
  | 'dots-horizontal'
  | 'model'
  | 'thinking'
  | 'activity'
  | 'credit-card'
  | 'message-circle'
  | 'message-square'
  | 'git-commit'
  | 'check-circle'
  | 'alert-circle'
  | 'layers'
  | 'users'
  | 'shield'
  | 'shield-check'
  | 'zap'
  | 'book'
  | 'book-open'
  | 'cpu'
  | 'bar-chart'
  | 'chart-bar'
  | 'trending-up'
  | 'calendar'
  | 'package'
  | 'puzzle'
  | 'wrench'
  | 'bug'
  | 'cloud'
  | 'filter'
  | 'bookmark'
  | 'tag'
  | 'lock'
  | 'key'
  | 'home'
  | 'inbox'
  | 'heart'
  | 'flame'
  | 'rocket'
  | 'compass'
  | 'ft-typescript'
  | 'ft-javascript'
  | 'ft-vue'
  | 'ft-svelte'
  | 'ft-astro'
  | 'ft-python'
  | 'ft-ruby'
  | 'ft-go'
  | 'ft-rust'
  | 'ft-java'
  | 'ft-jar'
  | 'ft-kotlin'
  | 'ft-scala'
  | 'ft-swift'
  | 'ft-c'
  | 'ft-h'
  | 'ft-cpp'
  | 'ft-csharp'
  | 'ft-php'
  | 'ft-console'
  | 'ft-powershell'
  | 'ft-command'
  | 'ft-database'
  | 'ft-graphql'
  | 'ft-prisma'
  | 'ft-html'
  | 'ft-xml'
  | 'ft-svg'
  | 'ft-css'
  | 'ft-sass'
  | 'ft-less'
  | 'ft-json'
  | 'ft-yaml'
  | 'ft-toml'
  | 'ft-editorconfig'
  | 'ft-markdown'
  | 'ft-mdx'
  | 'ft-lua'
  | 'ft-r'
  | 'ft-dart'
  | 'ft-zig'
  | 'ft-makefile'
  | 'ft-cmake'
  | 'ft-diff'
  | 'ft-proto'
  | 'ft-file'
  | 'ft-log'
  | 'ft-pdf'
  | 'ft-image'
  | 'ft-audio'
  | 'ft-video'
  | 'ft-zip'
  | 'ft-font'
  | 'ft-exe'
  | 'ft-dll'
  | 'ft-npm'
  | 'ft-pnpm'
  | 'ft-yarn'
  | 'ft-docker'
  | 'ft-git'
  | 'ft-readme'
  | 'ft-license'
  | 'ft-tsconfig'
  | 'ft-jsconfig'
  | 'ft-eslint'
  | 'ft-prettier'
  | 'ft-vite'
  | 'ft-vitest'
  | 'ft-webpack'
  | 'sliders-filled'
  | 'user-filled'
  | 'chat-bubble'
  | 'box'
  | 'monitor'
  | 'mobile-filled'
  | 'git-branch'
  | 'grid-filled'
  | 'hotkey'
  | 'wand'
  | 'external-link-filled'
  | 'external-arrow';

export type IconName = BuiltinIconName | ProjectIconName;

export { SIZE_PX, type IconSize } from '../iconResolver';

export interface IconEntry {
  component: Component;
  svg: string;
}

function entry(component: Component, svg: string): IconEntry {
  return { component, svg };
}

export const ICONS: Record<BuiltinIconName, IconEntry> = {
  'volume-off': entry(RiVolumeMuteLine, RawVolumeMuteLine),
  volume: entry(RiVolumeUpLine, RawVolumeUpLine),
  plus: entry(KimiAdd, RawKimiAdd),
  'chat-new': entry(KimiAddConversation, RawKimiAddConversation),
  'calendar-close': entry(RiCalendarCloseLine, RawCalendarCloseLine),
  'calendar-schedule': entry(RiCalendarScheduleLine, RawCalendarScheduleLine),
  'calendar-todo': entry(RiCalendarTodoLine, RawCalendarTodoLine),
  'tab-close-others': entry(KimiTabCloseOthers, RawKimiTabCloseOthers),
  'tab-close-right': entry(KimiTabCloseRight, RawKimiTabCloseRight),
  'tab-close': entry(TablerSquareX, RawTablerSquareX),
  'tabs-close-all': entry(TablerCopyX, RawTablerCopyX),
  close: entry(KimiClose, RawKimiClose),
  'close-filled': entry(KimiCloseFilled, RawKimiCloseFilled),
  check: entry(KimiCheck, RawKimiCheck),
  'check-check': entry(KimiCheckCheck, RawKimiCheckCheck),
  'circle-check': entry(KimiCircleCheck, RawKimiCircleCheck),
  'circle-check-filled': entry(KimiCircleCheckFilled, RawKimiCircleCheckFilled),
  'circle-empty': entry(KimiCircleEmpty, RawKimiCircleEmpty),
  'key-arrow-down': entry(KimiKeyArrowDown, RawKimiKeyArrowDown),
  'key-arrow-left': entry(KimiKeyArrowLeft, RawKimiKeyArrowLeft),
  'key-arrow-right': entry(KimiKeyArrowRight, RawKimiKeyArrowRight),
  'key-arrow-up': entry(KimiKeyArrowUp, RawKimiKeyArrowUp),
  'key-backspace': entry(KimiKeyBackspace, RawKimiKeyBackspace),
  'key-command': entry(KimiKeyCommand, RawKimiKeyCommand),
  'key-control': entry(KimiKeyControl, RawKimiKeyControl),
  'key-enter': entry(KimiKeyEnter, RawKimiKeyEnter),
  'key-option': entry(KimiKeyOption, RawKimiKeyOption),
  'key-plus': entry(KimiKeyPlus, RawKimiKeyPlus),
  'key-shift': entry(KimiKeyShift, RawKimiKeyShift),
  'key-tab': entry(KimiKeyTab, RawKimiKeyTab),
  'checkbox-checked': entry(KimiCheckboxChecked, RawKimiCheckboxChecked),
  'state-open': entry(TablerCircleDashed, RawTablerCircleDashed),
  'state-done': entry(TablerCircleCheck, RawTablerCircleCheck),
  archive: entry(KimiArchive, RawKimiArchive),
  browser: entry(KimiBrowser, RawKimiBrowser),
  at: entry(KimiAt, RawKimiAt),
  pointer: entry(TablerPointer, RawTablerPointer),
  'shape-square': entry(TablerSquare, RawTablerSquare),
  'shape-circle': entry(TablerCircle, RawTablerCircle),
  line: entry(TablerLine, RawTablerLine),
  'arrow-up-right': entry(TablerArrowUpRight, RawTablerArrowUpRight),
  highlight: entry(TablerHighlight, RawTablerHighlight),
  typography: entry(TablerTypography, RawTablerTypography),
  'grid-dots': entry(TablerGridDots, RawTablerGridDots),
  blur: entry(TablerBlur, RawTablerBlur),
  eraser: entry(TablerEraser, RawTablerEraser),
  redo: entry(TablerArrowForwardUp, RawTablerArrowForwardUp),
  screenshot: entry(KimiScreenshot, RawKimiScreenshot),
  search: entry(KimiSearch, RawKimiSearch),
  'session-info': entry(KimiSessionInfo, RawKimiSessionInfo),
  copy: entry(KimiCopy, RawKimiCopy),
  'tab-new-right': entry(KimiTabNewRight, RawKimiTabNewRight),

  'text-wrap': entry(TablerTextWrap, RawTablerTextWrap),
  'text-wrap-disabled': entry(TablerTextWrapDisabled, RawTablerTextWrapDisabled),
  'list-numbers': entry(TablerListNumbers, RawTablerListNumbers),
  'refresh': entry(KimiRefresh, RawKimiRefresh),
  link: entry(KimiLink, RawKimiLink),
  'external-link': entry(KimiExternalLink, RawKimiExternalLink),
  'link-off': entry(TablerLinkOff, RawTablerLinkOff),
  pip: entry(TablerPictureInPicture, RawTablerPictureInPicture),
  download: entry(KimiDownload, RawKimiDownload),
  'map-pin': entry(TablerMapPin, RawTablerMapPin),
  'camera': entry(TablerCamera, RawTablerCamera),
  'microphone': entry(TablerMicrophone, RawTablerMicrophone),
  'bell': entry(TablerBell, RawTablerBell),
  printer: entry(TablerPrinter, RawTablerPrinter),
  'zoom-scan': entry(TablerZoomScan, RawTablerZoomScan),
  crosshair: entry(TablerCrosshair, RawTablerCrosshair),
  history: entry(TablerHistory, RawTablerHistory),
  undo: entry(KimiUndo, RawKimiUndo),
  send: entry(KimiSend, RawKimiSend),
  image: entry(KimiImage, RawKimiImage),
  settings: entry(KimiSetting, RawKimiSetting),
  sliders: entry(KimiSliders, RawKimiSliders),
  'light-mode': entry(KimiLightMode, RawKimiLightMode),
  'dark-mode': entry(KimiDarkMode, RawKimiDarkMode),
  'follow-system': entry(KimiFollowSystem, RawKimiFollowSystem),
  'log-in': entry(KimiSignIn, RawKimiSignIn),
  'log-out': entry(KimiSignOut, RawKimiSignOut),
  hand: entry(KimiHand, RawKimiHand),
  'full-access': entry(KimiFullAccess, RawKimiFullAccess),
  'shield-question': entry(KimiShieldQuestion, RawKimiShieldQuestion),
  'side-chat': entry(KimiSideChat, RawKimiSideChat),
  'chevron-down': entry(KimiChevronDown, RawKimiChevronDown),
  'chevron-right': entry(KimiChevronRight, RawKimiChevronRight),
  'chevron-left': entry(TablerChevronLeft, RawTablerChevronLeft),
  'chevron-up': entry(KimiChevronUp, RawKimiChevronUp),
  'arrow-up': entry(KimiArrowUp, RawKimiArrowUp),
  'arrow-down': entry(KimiArrowDown, RawKimiArrowDown),
  'arrow-right': entry(KimiArrowRight, RawKimiArrowRight),
  'arrow-left': entry(KimiArrowLeft, RawKimiArrowLeft),
  minus: entry(KimiMinus, RawKimiMinus),
  microscope: entry(KimiMicroscope, RawKimiMicroscope),
  flask: entry(TablerFlask, RawTablerFlask),
  'panel-collapse': entry(KimiLeftBar, RawKimiLeftBar),
  'panel-collapse-right': entry(KimiRightPanel, RawKimiRightPanel),
  'panel-expand': entry(KimiLeftPanelExpand, RawKimiLeftPanelExpand),
  'panel-expand-right': entry(KimiRightPanelExpand, RawKimiRightPanelExpand),
  expand: entry(KimiExpand, RawKimiExpand),
  collapse: entry(KimiCollapse, RawKimiCollapse),
  list: entry(KimiList, RawKimiList),
  'view-switch': entry(KimiViewSwitch, RawKimiViewSwitch),
  'tree-view': entry(RiNodeTree, RawNodeTree),
  sort: entry(RiSortDesc, RawSortDesc),
  grip: entry(KimiGrip, RawKimiGrip),
  'session-admin': entry(TablerAdjustmentsHorizontal, RawTablerAdjustmentsHorizontal),
  folder: entry(KimiFolderOpen, RawKimiFolderOpen),
  'folder-closed': entry(KimiFolder, RawKimiFolder),
  'folder-jump': entry(KimiFolderJump, RawKimiFolderJump),
  'folder-plus': entry(KimiAddFolder, RawKimiAddFolder),
  'folder-solid': entry(RiFolderFill, RawFolderFill),
  'folder-tree': entry(KimiFolderTree, RawKimiFolderTree),
  'folder-symlink': entry(TablerFolderSymlink, RawTablerFolderSymlink),
  file: entry(KimiFile, RawKimiFile),
  'file-symlink': entry(TablerFileSymlink, RawTablerFileSymlink),
  'file-diff': entry(TablerFileDiff, RawTablerFileDiff),
  'file-text': entry(KimiFileText, RawKimiFileText),
  'file-edit': entry(KimiEdit, RawKimiEdit),
  'file-plus': entry(RiFileAddLine, RawFileAddLine),
  'file-off': entry(KimiFile, RawKimiFile),
  attachment: entry(TablerPaperclip, RawTablerPaperclip),
  'image-off': entry(KimiImageFailed, RawKimiImageFailed),
  eye: entry(RiEyeLine, RawEyeLine),
  'eye-off': entry(RiEyeOffLine, RawEyeOffLine),
  code: entry(RiCodeLine, RawCodeLine),
  terminal: entry(KimiTerminal, RawKimiTerminal),
  server: entry(KimiServer, RawKimiServer),
  'device-desktop': entry(TablerDeviceDesktop, RawTablerDeviceDesktop),
  'device-mobile': entry(TablerDeviceMobile, RawTablerDeviceMobile),
  'device-rotate': entry(TablerDeviceMobileRotated, RawTablerDeviceMobileRotated),
  pencil: entry(KimiPencil, RawKimiPencil),
  tool: entry(RiToolsLine, RawToolsLine),
  glob: entry(RiBracesLine, RawBracesLine),
  globe: entry(KimiGlobe, RawKimiGlobe),
  translate: entry(KimiTranslate, RawKimiTranslate),
  'check-list': entry(KimiTodo, RawKimiTodo),
  mcp: entry(KimiMcp, RawKimiMcp),
  plugin: entry(KimiPlugin, RawKimiPlugin),
  skill: entry(KimiSkill, RawKimiSkill),
  hook: entry(KimiHook, RawKimiHook),
  blocks: entry(TablerBlocks, RawTablerBlocks),
  database: entry(TablerDatabase, RawTablerDatabase),
  'layout-grid': entry(TablerLayoutGrid, RawTablerLayoutGrid),
  kanban: entry(TablerLayoutKanban, RawTablerLayoutKanban),
  bolt: entry(RiFlashlightLine, RawFlashlightLine),
  sparkling: entry(RiSparklingLine, RawSparklingLine),
  keyboard: entry(KimiKeyboard, RawKimiKeyboard),
  trash: entry(KimiTrash, RawKimiTrash),
  'git-fork': entry(RiGitForkLine, RawGitForkLine),
  'git-fork-cloud': entry(KimiGitForkCloud, RawKimiGitForkCloud),
  'git-fork-off': entry(KimiGitForkOff, RawKimiGitForkOff),
  'git-branch-cloud': entry(KimiGitBranchCloud, RawKimiGitBranchCloud),
  'worktree-branch': entry(RiGitBranchLine, RawGitBranchLine),
  'git-merge': entry(RiGitMergeLine, RawGitMergeLine),
  'git-pull-request': entry(RiGitPullRequestLine, RawGitPullRequestLine),
  message: entry(KimiComment, RawKimiComment),
  mail: entry(KimiMail, RawKimiMail),
  user: entry(KimiUser, RawKimiUser),
  info: entry(KimiInfo, RawKimiInfo),
  exclamation: entry(KimiExclamation, RawKimiExclamation),
  ban: entry(KimiBan, RawKimiBan),
  'help-circle': entry(KimiQuestion, RawKimiQuestion),
  'alert-triangle': entry(KimiWarning, RawKimiWarning),
  clock: entry(KimiClock, RawKimiClock),
  'browser-pointer': entry(KimiBrowserPointer, RawKimiBrowserPointer),
  robot: entry(KimiRobot, RawKimiRobot),
  kimi: entry(KimiMark, RawKimiMark),
  sparkles: entry(KimiTask, RawKimiTask),
  tower: entry(TablerTower, RawTablerTower),
  'gen-title': entry(KimiGenTitle, RawKimiGenTitle),
  histogram: entry(KimiHistogram, RawKimiHistogram),
  music: entry(KimiMusic, RawKimiMusic),
  emoji: entry(RiEmotionLine, RawEmotionLine),
  target: entry(KimiTarget, RawKimiTarget),
  pause: entry(KimiPause, RawKimiPause),
  play: entry(KimiPlay, RawKimiPlay),
  power: entry(KimiPower, RawKimiPower),
  pin: entry(RiPushpinLine, RawPushpinLine),
  stop: entry(KimiStop, RawKimiStop),
  star: entry(RiStarFill, RawStarFill),
  'star-outline': entry(RiStarLine, RawStarLine),
  unpin: entry(RiUnpinLine, RawUnpinLine),
  'dots-horizontal': entry(KimiMore, RawKimiMore),
  model: entry(KimiModel, RawKimiModel),
  thinking: entry(KimiThinking, RawKimiThinking),
  activity: entry(TablerActivity, RawTablerActivity),
  'credit-card': entry(TablerCreditCard, RawTablerCreditCard),
  'message-circle': entry(TablerMessageCircle, RawTablerMessageCircle),
  'message-square': entry(KimiComment, RawKimiComment),
  'git-commit': entry(TablerGitCommit, RawTablerGitCommit),
  'check-circle': entry(KimiCircleCheck, RawKimiCircleCheck),
  'alert-circle': entry(TablerAlertCircle, RawTablerAlertCircle),
  layers: entry(TablerStack2, RawTablerStack2),
  users: entry(TablerUsers, RawTablerUsers),
  shield: entry(TablerShield, RawTablerShield),
  'shield-check': entry(TablerShieldCheck, RawTablerShieldCheck),
  zap: entry(RiFlashlightLine, RawFlashlightLine),
  book: entry(TablerBook2, RawTablerBook2),
  'book-open': entry(TablerBook, RawTablerBook),
  cpu: entry(TablerCpu, RawTablerCpu),
  'bar-chart': entry(TablerChartBar, RawTablerChartBar),
  'chart-bar': entry(TablerChartBar, RawTablerChartBar),
  'trending-up': entry(TablerTrendingUp, RawTablerTrendingUp),
  calendar: entry(TablerCalendar, RawTablerCalendar),
  package: entry(TablerPackage, RawTablerPackage),
  puzzle: entry(KimiPlugin, RawKimiPlugin),
  wrench: entry(RiToolsLine, RawToolsLine),
  bug: entry(TablerBug, RawTablerBug),
  cloud: entry(TablerCloud, RawTablerCloud),
  filter: entry(TablerFilter, RawTablerFilter),
  bookmark: entry(TablerBookmark, RawTablerBookmark),
  tag: entry(TablerTag, RawTablerTag),
  lock: entry(TablerLock, RawTablerLock),
  key: entry(TablerKey, RawTablerKey),
  home: entry(TablerHome, RawTablerHome),
  inbox: entry(TablerInbox, RawTablerInbox),
  heart: entry(TablerHeart, RawTablerHeart),
  flame: entry(TablerFlame, RawTablerFlame),
  rocket: entry(TablerRocket, RawTablerRocket),
  compass: entry(TablerCompass, RawTablerCompass),
  'ft-typescript': entry(FtTypescript, RawFtTypescript),
  'ft-javascript': entry(FtJavascript, RawFtJavascript),
  'ft-vue': entry(FtVue, RawFtVue),
  'ft-svelte': entry(FtSvelte, RawFtSvelte),
  'ft-astro': entry(FtAstro, RawFtAstro),
  'ft-python': entry(FtPython, RawFtPython),
  'ft-ruby': entry(FtRuby, RawFtRuby),
  'ft-go': entry(FtGo, RawFtGo),
  'ft-rust': entry(FtRust, RawFtRust),
  'ft-java': entry(FtJava, RawFtJava),
  'ft-jar': entry(FtJar, RawFtJar),
  'ft-kotlin': entry(FtKotlin, RawFtKotlin),
  'ft-scala': entry(FtScala, RawFtScala),
  'ft-swift': entry(FtSwift, RawFtSwift),
  'ft-c': entry(FtC, RawFtC),
  'ft-h': entry(FtH, RawFtH),
  'ft-cpp': entry(FtCpp, RawFtCpp),
  'ft-csharp': entry(FtCsharp, RawFtCsharp),
  'ft-php': entry(FtPhp, RawFtPhp),
  'ft-console': entry(FtConsole, RawFtConsole),
  'ft-powershell': entry(FtPowershell, RawFtPowershell),
  'ft-command': entry(FtCommand, RawFtCommand),
  'ft-database': entry(FtDatabase, RawFtDatabase),
  'ft-graphql': entry(FtGraphql, RawFtGraphql),
  'ft-prisma': entry(FtPrisma, RawFtPrisma),
  'ft-html': entry(FtHtml, RawFtHtml),
  'ft-xml': entry(FtXml, RawFtXml),
  'ft-svg': entry(FtSvg, RawFtSvg),
  'ft-css': entry(FtCss, RawFtCss),
  'ft-sass': entry(FtSass, RawFtSass),
  'ft-less': entry(FtLess, RawFtLess),
  'ft-json': entry(FtJson, RawFtJson),
  'ft-yaml': entry(FtYaml, RawFtYaml),
  'ft-toml': entry(FtToml, RawFtToml),
  'ft-editorconfig': entry(FtEditorconfig, RawFtEditorconfig),
  'ft-markdown': entry(FtMarkdown, RawFtMarkdown),
  'ft-mdx': entry(FtMdx, RawFtMdx),
  'ft-lua': entry(FtLua, RawFtLua),
  'ft-r': entry(FtR, RawFtR),
  'ft-dart': entry(FtDart, RawFtDart),
  'ft-zig': entry(FtZig, RawFtZig),
  'ft-makefile': entry(FtMakefile, RawFtMakefile),
  'ft-cmake': entry(FtCmake, RawFtCmake),
  'ft-diff': entry(FtDiff, RawFtDiff),
  'ft-proto': entry(FtProto, RawFtProto),
  'ft-file': entry(FtFile, RawFtFile),
  'ft-log': entry(FtLog, RawFtLog),
  'ft-pdf': entry(FtPdf, RawFtPdf),
  'ft-image': entry(FtImage, RawFtImage),
  'ft-audio': entry(FtAudio, RawFtAudio),
  'ft-video': entry(FtVideo, RawFtVideo),
  'ft-zip': entry(FtZip, RawFtZip),
  'ft-font': entry(FtFont, RawFtFont),
  'ft-exe': entry(FtExe, RawFtExe),
  'ft-dll': entry(FtDll, RawFtDll),
  'ft-npm': entry(FtNpm, RawFtNpm),
  'ft-pnpm': entry(FtPnpm, RawFtPnpm),
  'ft-yarn': entry(FtYarn, RawFtYarn),
  'ft-docker': entry(FtDocker, RawFtDocker),
  'ft-git': entry(FtGit, RawFtGit),
  'ft-readme': entry(FtReadme, RawFtReadme),
  'ft-license': entry(FtLicense, RawFtLicense),
  'ft-tsconfig': entry(FtTsconfig, RawFtTsconfig),
  'ft-jsconfig': entry(FtJsconfig, RawFtJsconfig),
  'ft-eslint': entry(FtEslint, RawFtEslint),
  'ft-prettier': entry(FtPrettier, RawFtPrettier),
  'ft-vite': entry(FtVite, RawFtVite),
  'ft-vitest': entry(FtVitest, RawFtVitest),
  'ft-webpack': entry(FtWebpack, RawFtWebpack),
  'sliders-filled': entry(KimiSlidersFilled, RawKimiSlidersFilled),
  'user-filled': entry(KimiUserFilled, RawKimiUserFilled),
  'chat-bubble': entry(KimiChatBubble, RawKimiChatBubble),
  box: entry(KimiBox, RawKimiBox),
  monitor: entry(KimiMonitor, RawKimiMonitor),
  'mobile-filled': entry(KimiMobileFilled, RawKimiMobileFilled),
  'git-branch': entry(KimiGitBranch, RawKimiGitBranch),
  'grid-filled': entry(KimiGridFilled, RawKimiGridFilled),
  hotkey: entry(KimiHotkey, RawKimiHotkey),
  wand: entry(KimiWand, RawKimiWand),
  'external-link-filled': entry(KimiExternalLinkFilled, RawKimiExternalLinkFilled),
  'external-arrow': entry(KimiExternalArrow, RawKimiExternalArrow),
};

export const PLUGIN_ICON_ALIASES: Readonly<Record<string, IconName>> = {
  'sliders-horizontal': 'sliders',
  'bar-chart-2': 'bar-chart',
  layout: 'layout-grid',
  'layout-dashboard': 'layout-grid',
  box: 'package',
  bot: 'robot',
  'circle-alert': 'alert-circle',
  'circle-help': 'help-circle',
  'check-square': 'checkbox-checked',
  'check-circle-2': 'check-circle',
  'x-circle': 'ban',
  'link-2': 'link',
  'trash-2': 'trash',
  edit: 'file-edit',
  'edit-2': 'pencil',
  'edit-3': 'pencil',
  pen: 'pencil',
  'folder-open': 'folder',
  'refresh-cw': 'refresh',
  'rotate-cw': 'refresh',
  'settings-2': 'sliders',
  'list-todo': 'check-list',
  'list-checks': 'check-list',
  'wand-2': 'wand',
  'sparkles-2': 'sparkles',
};

export function resolveBuiltinIconName(raw: string | undefined): IconName | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (Object.hasOwn(ICONS, trimmed)) {
    return trimmed as IconName;
  }
  if (Object.hasOwn(PLUGIN_ICON_ALIASES, trimmed)) {
    return PLUGIN_ICON_ALIASES[trimmed] ?? null;
  }
  return null;
}

const ALL_ICONS: Record<IconName, IconEntry> = { ...ICONS, ...PROJECT_ICONS };

export function getIcon(name: IconName): IconEntry {
  return ALL_ICONS[name];
}

function applySize(svg: string, px: number): string {
  return svg
    .replace(/<svg\b[^>]*>/, (tag) => tag.replace(/\s(?:width|height)="[^"]*"/g, ''))
    .replace(/^<svg\b/, `<svg class="kw-icon" width="${px}" height="${px}" aria-hidden="true"`);
}

export function iconSvg(name: IconName, size: IconSize = 'md'): string {
  const entry = ALL_ICONS[name];
  if (!entry) return '';
  return applySize(entry.svg, SIZE_PX[size]);
}
