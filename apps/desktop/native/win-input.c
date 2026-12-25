// win-input.c — the only native code of SHERZ: mouse and keyboard input on Windows (SendInput) and a few questions about windows.
// It makes no decisions: src/control.cjs decides what is allowed, src/win-input.cjs calls this. Node-API is looked up at run time, so one file works in every Electron / Node version.
// Build (any system with MinGW):  x86_64-w64-mingw32-gcc -shared -O2 -s -static -o win-input.node win-input.c -luser32 -ldwmapi
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <dwmapi.h>
#include <stdint.h>
typedef void *env_t, *val_t, *info_t; typedef val_t (*cb_t)(env_t, info_t);
#define API(r, n, a) static r (*n) a;
API(int, napi_get_cb_info, (env_t, info_t, size_t *, val_t *, val_t *, void **)) API(int, napi_create_function, (env_t, const char *, size_t, cb_t, void *, val_t *)) API(int, napi_set_named_property, (env_t, val_t, const char *, val_t))
API(int, napi_get_value_double, (env_t, val_t, double *)) API(int, napi_create_double, (env_t, double, val_t *)) API(int, napi_create_object, (env_t, val_t *)) API(int, napi_get_boolean, (env_t, int, val_t *)) API(int, napi_create_string_utf16, (env_t, const uint16_t *, size_t, val_t *))
API(int, napi_get_array_length, (env_t, val_t, uint32_t *)) API(int, napi_get_element, (env_t, val_t, uint32_t, val_t *))
#undef API
static double arg(env_t e, val_t v) { double d = 0; napi_get_value_double(e, v, &d); return d; }
static val_t num(env_t e, double d) { val_t v; napi_create_double(e, d, &v); return v; }
static val_t yesno(env_t e, int b) { val_t v; napi_get_boolean(e, b != 0, &v); return v; }
static val_t text(env_t e, const wchar_t *s, int n) { val_t v; napi_create_string_utf16(e, (const uint16_t *)s, n < 0 ? 0 : n, &v); return v; }
#define ARGS(n) size_t c = n; val_t a[n] = {0}; napi_get_cb_info(e, i, &c, a, 0, 0);
#define HW(v) ((HWND)(intptr_t)arg(e, v))

static val_t Cursor(env_t e, info_t i) { POINT p = {0}; GetCursorPos(&p); val_t o; napi_create_object(e, &o); napi_set_named_property(e, o, "x", num(e, p.x)); napi_set_named_property(e, o, "y", num(e, p.y)); return o; }
static val_t Move(env_t e, info_t i) { ARGS(2) return yesno(e, SetCursorPos((int)arg(e, a[0]), (int)arg(e, a[1]))); }
// mouse([flags, data, flags, data, …])   keys([vk, scan, flags, …])   → true when Windows accepted all of it
static val_t Send(env_t e, info_t i, int kb) {
  ARGS(1) uint32_t n = 0; napi_get_array_length(e, a[0], &n); int per = kb ? 3 : 2, m = n / per; if (m < 1 || m > 64) return yesno(e, 0);
  INPUT in[64]; ZeroMemory(in, sizeof in);
  for (int k = 0; k < m; k++) {
    double d[3] = {0}; for (int j = 0; j < per; j++) { val_t v; napi_get_element(e, a[0], k * per + j, &v); d[j] = arg(e, v); }
    if (kb) { in[k].type = INPUT_KEYBOARD; in[k].ki.wVk = (WORD)d[0]; in[k].ki.wScan = (WORD)d[1]; in[k].ki.dwFlags = (DWORD)d[2]; }
    else { in[k].type = INPUT_MOUSE; in[k].mi.dwFlags = (DWORD)d[0]; in[k].mi.mouseData = (DWORD)(int)d[1]; }
  }
  return yesno(e, SendInput(m, in, sizeof(INPUT)) == (UINT)m);
}
static val_t Mouse(env_t e, info_t i) { return Send(e, i, 0); }
static val_t Keys(env_t e, info_t i) { return Send(e, i, 1); }
static val_t Foreground(env_t e, info_t i) { return num(e, (double)(intptr_t)GetForegroundWindow()); }
static val_t Focus(env_t e, info_t i) { ARGS(1) HWND h = HW(a[0]); if (IsIconic(h)) ShowWindow(h, SW_RESTORE); return yesno(e, SetForegroundWindow(h)); }
static val_t At(env_t e, info_t i) { ARGS(2) POINT p = { (LONG)arg(e, a[0]), (LONG)arg(e, a[1]) }; HWND h = WindowFromPoint(p); return num(e, (double)(intptr_t)(h ? GetAncestor(h, GA_ROOT) : 0)); }
static val_t Window(env_t e, info_t i) {
  ARGS(1) HWND h = HW(a[0]); val_t o; napi_create_object(e, &o); napi_set_named_property(e, o, "exists", yesno(e, IsWindow(h))); if (!IsWindow(h)) return o;
  RECT r = {0}; if (DwmGetWindowAttribute(h, DWMWA_EXTENDED_FRAME_BOUNDS, &r, sizeof r) != S_OK) GetWindowRect(h, &r);      // the visible frame, without the invisible border Windows adds
  wchar_t s[512]; DWORD pid = 0; GetWindowThreadProcessId(h, &pid);
  napi_set_named_property(e, o, "title", text(e, s, GetWindowTextW(h, s, 512))); napi_set_named_property(e, o, "cls", text(e, s, GetClassNameW(h, s, 512)));
  wchar_t exe[MAX_PATH]; DWORD n = MAX_PATH; HANDLE p = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid); if (!p || !QueryFullProcessImageNameW(p, 0, exe, &n)) n = 0; if (p) CloseHandle(p);
  napi_set_named_property(e, o, "exe", text(e, exe, (int)n)); napi_set_named_property(e, o, "pid", num(e, pid)); napi_set_named_property(e, o, "minimized", yesno(e, IsIconic(h)));
  napi_set_named_property(e, o, "x", num(e, r.left)); napi_set_named_property(e, o, "y", num(e, r.top)); napi_set_named_property(e, o, "width", num(e, r.right - r.left)); napi_set_named_property(e, o, "height", num(e, r.bottom - r.top));
  // the box that has the keyboard is a classic password field
  GUITHREADINFO g = { sizeof g }; int secret = 0; if (GetGUIThreadInfo(GetWindowThreadProcessId(h, 0), &g) && g.hwndFocus) { wchar_t q[64]; GetClassNameW(g.hwndFocus, q, 64); secret = !lstrcmpiW(q, L"Edit") && (GetWindowLongW(g.hwndFocus, GWL_STYLE) & ES_PASSWORD); }
  napi_set_named_property(e, o, "secret", yesno(e, secret)); return o;
}
static void put(env_t e, val_t x, const char *n, cb_t f) { val_t v; napi_create_function(e, n, (size_t)-1, f, 0, &v); napi_set_named_property(e, x, n, v); }
__declspec(dllexport) int32_t node_api_module_get_api_version_v1(void) { return 8; }
__declspec(dllexport) val_t napi_register_module_v1(env_t e, val_t x) {
  HMODULE m = GetModuleHandleW(0);
#define GET(n) if (!(n = (void *)GetProcAddress(m, #n))) return x;
  GET(napi_get_cb_info) GET(napi_create_function) GET(napi_set_named_property) GET(napi_get_value_double) GET(napi_create_double) GET(napi_create_object) GET(napi_get_boolean) GET(napi_create_string_utf16) GET(napi_get_array_length) GET(napi_get_element)
  put(e, x, "cursor", Cursor); put(e, x, "move", Move); put(e, x, "mouse", Mouse); put(e, x, "keys", Keys); put(e, x, "foreground", Foreground); put(e, x, "focus", Focus); put(e, x, "at", At); put(e, x, "window", Window); return x;
}
