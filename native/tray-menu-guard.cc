// In-process Win32 guard for Electron's tray context menu.
//
// MyDockFinder (and similar shell replacements) can:
//  1. send a second context-menu notification shortly after the first one (menu re-created);
//  2. move a foreign popup menu under its own top-bar icon with SetWindowPos.
//
// Duplicate clicks are filtered in JS (electron/main.ts). This module disables the second part:
// newly created Electron views-menu popups (titleless WS_POPUP Chrome_WidgetWin_1 windows) are
// subclassed and their WM_WINDOWPOSCHANGING is pinned to the position chosen at creation.
//
// It uses no Node-API imports (so it works in both electron.exe and the packaged Detent.exe
// without a delay-load hook): node's loader calls napi_register_module_v1 on require(), the
// hooks are installed there and the original exports object is returned untouched.
//
// Set DETENT_TRAY_GUARD_LOG=<path> to append diagnostics.

#define NOMINMAX
#include <windows.h>

#include <cstdarg>
#include <cstdint>
#include <cstdio>
#include <string>
#include <unordered_map>

namespace {

struct WinInfo {
  WNDPROC orig = nullptr;
  RECT locked{};
};

std::unordered_map<HWND, WinInfo> g_windows;
std::unordered_map<HWND, RECT> g_pending;
HHOOK g_cbt = nullptr;
HWINEVENTHOOK g_win_event = nullptr;
HINSTANCE g_module = nullptr;
DWORD g_main_thread = 0;
std::wstring g_log_path;
bool g_installed = false;

void Log(const char* fmt, ...) {
  if (g_log_path.empty()) return;
  FILE* f = nullptr;
  if (_wfopen_s(&f, g_log_path.c_str(), L"a") != 0 || !f) return;
  va_list args;
  va_start(args, fmt);
  vfprintf(f, fmt, args);
  va_end(args);
  fputc('\n', f);
  fclose(f);
}

bool IsMenuWindow(HWND hwnd, bool require_visible) {
  wchar_t cls[128];
  if (!GetClassNameW(hwnd, cls, 128)) return false;
  if (wcscmp(cls, L"Chrome_WidgetWin_1") != 0) return false;
  LONG_PTR style = GetWindowLongPtrW(hwnd, GWL_STYLE);
  if (!(style & WS_POPUP) || (style & WS_CHILD) || (style & WS_CAPTION)) return false;
  if (GetWindowTextLengthW(hwnd) != 0) return false;
  if (require_visible && !IsWindowVisible(hwnd)) return false;
  RECT r{};
  if (!GetWindowRect(hwnd, &r)) return false;
  if (r.right - r.left <= 0 || r.bottom - r.top <= 0) return false;
  return true;
}

LRESULT CALLBACK SubclassProc(HWND hwnd, UINT msg, WPARAM wp, LPARAM lp) {
  auto it = g_windows.find(hwnd);
  if (it == g_windows.end()) return DefWindowProcW(hwnd, msg, wp, lp);
  WNDPROC orig = it->second.orig;
  RECT locked = it->second.locked;
  if (msg == WM_WINDOWPOSCHANGING && lp) {
    WINDOWPOS* p = reinterpret_cast<WINDOWPOS*>(lp);
    if (!(p->flags & SWP_NOMOVE)) {
      if (p->x != locked.left || p->y != locked.top) {
        Log("menu hwnd=%p block move (%d,%d) -> (%ld,%ld)", hwnd, p->x, p->y, locked.left, locked.top);
        p->x = locked.left;
        p->y = locked.top;
        p->flags &= ~SWP_NOMOVE;
      }
    }
  } else if (msg == WM_NCDESTROY) {
    SetWindowLongPtrW(hwnd, GWLP_WNDPROC, reinterpret_cast<LONG_PTR>(orig));
    g_windows.erase(it);
    Log("menu hwnd=%p destroyed", hwnd);
    return CallWindowProcW(orig, hwnd, msg, wp, lp);
  }
  return CallWindowProcW(orig, hwnd, msg, wp, lp);
}

void TryHook(HWND hwnd, const char* source, bool require_visible) {
  if (!hwnd || g_windows.count(hwnd)) return;
  if (!IsMenuWindow(hwnd, require_visible)) return;
  RECT r{};
  auto pit = g_pending.find(hwnd);
  if (pit != g_pending.end()) {
    r = pit->second;
    g_pending.erase(pit);
  } else if (!GetWindowRect(hwnd, &r)) {
    return;
  }
  if (r.right - r.left <= 0 || r.bottom - r.top <= 0) return;
  SetLastError(0);
  LONG_PTR old = SetWindowLongPtrW(hwnd, GWLP_WNDPROC, reinterpret_cast<LONG_PTR>(SubclassProc));
  if (!old && GetLastError() != 0) {
    Log("subclass failed hwnd=%p err=%lu", hwnd, GetLastError());
    return;
  }
  WinInfo info;
  info.orig = reinterpret_cast<WNDPROC>(old);
  info.locked = r;
  g_windows[hwnd] = info;
  Log("hooked menu hwnd=%p src=%s rect=%ld,%ld,%ld,%ld", hwnd, source, r.left, r.top, r.right, r.bottom);
}

LRESULT CALLBACK CbtProc(int code, WPARAM wp, LPARAM lp) {
  if (code >= 0) {
    if (code == HCBT_CREATEWND && lp) {
      auto* cbt = reinterpret_cast<CBT_CREATEWND*>(lp);
      if (cbt && cbt->lpcs) {
        CREATESTRUCTW* cs = cbt->lpcs;
        if ((cs->style & WS_POPUP) && !(cs->style & WS_CHILD) && !(cs->style & WS_CAPTION) &&
            (cs->lpszName == nullptr || cs->lpszName[0] == 0)) {
          HWND hwnd = reinterpret_cast<HWND>(wp);
          RECT r{cs->x, cs->y, cs->x + cs->cx, cs->y + cs->cy};
          if (hwnd) g_pending[hwnd] = r;
          Log("HCBT_CREATE hwnd=%p style=0x%llx ex=0x%llx xy=%d,%d wh=%d,%d", hwnd,
              static_cast<unsigned long long>(cs->style),
              static_cast<unsigned long long>(cs->dwExStyle), cs->x, cs->y, cs->cx, cs->cy);
        }
      }
    } else if (code == HCBT_ACTIVATE || code == HCBT_SETFOCUS) {
      TryHook(reinterpret_cast<HWND>(wp), code == HCBT_ACTIVATE ? "activate" : "setfocus", false);
    }
  }
  return CallNextHookEx(g_cbt, code, wp, lp);
}

void CALLBACK WinEventProc(HWINEVENTHOOK, DWORD event, HWND hwnd, LONG idObject, LONG idChild, DWORD, DWORD) {
  if (idObject != OBJID_WINDOW || idChild != CHILDID_SELF || !hwnd) return;
  if (event == EVENT_OBJECT_SHOW) {
    TryHook(hwnd, "show", true);
  } else if (event == EVENT_OBJECT_DESTROY) {
    g_pending.erase(hwnd);
  }
}

void InstallInternal() {
  if (g_installed) return;
  wchar_t buf[MAX_PATH * 2];
  DWORD n = GetEnvironmentVariableW(L"DETENT_TRAY_GUARD_LOG", buf, MAX_PATH * 2);
  if (n > 0 && n < MAX_PATH * 2) g_log_path.assign(buf, n);
  if (!g_module) {
    GetModuleHandleExW(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT,
                       reinterpret_cast<LPCWSTR>(&CbtProc), &g_module);
  }
  g_main_thread = GetCurrentThreadId();
  if (!g_cbt) g_cbt = SetWindowsHookExW(WH_CBT, CbtProc, g_module, g_main_thread);
  DWORD cbt_err = g_cbt ? 0 : GetLastError();
  if (!g_win_event) {
    g_win_event = SetWinEventHook(EVENT_OBJECT_CREATE, EVENT_OBJECT_SHOW, nullptr, WinEventProc,
                                  GetCurrentProcessId(), 0, WINEVENT_OUTOFCONTEXT);
  }
  DWORD we_err = g_win_event ? 0 : GetLastError();
  g_installed = true;
  Log("install cbt=%p err=%lu winevent=%p err=%lu tid=%lu", g_cbt, cbt_err, g_win_event, we_err, g_main_thread);
}

}  // namespace

extern "C" __declspec(dllexport) int32_t node_api_module_get_api_version_v1(void) {
  return 8;  // Node-API version; no functions are actually imported.
}

extern "C" __declspec(dllexport) void* napi_register_module_v1(void* /*env*/, void* exports) {
  InstallInternal();
  return exports;
}
