#include "host.h"
#include "panel_chrome.h"
#include "host_ui_occlusion.h"
#include "radar_surface.h"
#include "sdk_input.h"
#include "private_edit.h"
#include "coordination_popup.h"
#include <unknwn.h>
#include <objbase.h>
#include "WebView2.h"
#include "WebView2EnvironmentOptions.h"
#include "embedded_assets.h"
#include "auth_client.h"
#include <wrl.h>
#include <shlwapi.h>
#include <shellapi.h>
#include <vector>
#include <fstream>
#include <algorithm>
#include <atomic>
#include <map>
#include <cmath>
#include <cstring>
using Microsoft::WRL::ComPtr;
using Microsoft::WRL::Callback;
namespace saaman {
namespace {
constexpr UINT ShowMessage=WM_APP+41,StopMessage=WM_APP+42,CloseAuth=WM_APP+43,HideMessage=WM_APP+44,PulseMessage=WM_APP+45,AttachMessage=WM_APP+46,ToggleMessage=WM_APP+47,InputMessage=WM_APP+48,EditMessage=WM_APP+49,AircraftSelectionMessage=WM_APP+50,AircraftHoverResetMessage=WM_APP+51;
constexpr UINT ResetLayoutMessage=WM_APP+52;
struct Attachment {HWND parent{};RECT reportedRadar{},radar{},visibleRadar{};int monitorCount=0;};
RECT ClientRadarBounds(HWND parent,RECT area){
    RECT client{},visible{};
    return GetClientRect(parent,&client)&&IntersectRect(&visible,&area,&client)?visible:area;
}
RECT VisibleRadarBounds(HWND parent,RECT area,bool test){
    if(test)return area;
    // A move between monitors can clip the radar without changing its client size.
    RECT screen=area,visible{};
    MapWindowPoints(parent,HWND_DESKTOP,reinterpret_cast<POINT*>(&screen),2);
    MONITORINFO monitor{sizeof(MONITORINFO)};
    if(!GetMonitorInfoW(MonitorFromRect(&screen,MONITOR_DEFAULTTONEAREST),&monitor)||!IntersectRect(&visible,&screen,&monitor.rcWork))return area;
    MapWindowPoints(HWND_DESKTOP,parent,reinterpret_cast<POINT*>(&visible),2);
    return visible;
}
struct TitleVisibility {RECT bounds;bool reachable=false;};
BOOL CALLBACK CheckTitleVisibility(HMONITOR monitor,HDC,LPRECT,LPARAM parameter){
    auto& title=*reinterpret_cast<TitleVisibility*>(parameter);
    MONITORINFO info{sizeof(MONITORINFO)};RECT visible{};
    if(GetMonitorInfoW(monitor,&info)&&IntersectRect(&visible,&title.bounds,&info.rcWork)){
        const LONG width=title.bounds.right-title.bounds.left,height=title.bounds.bottom-title.bounds.top;
        title.reachable=visible.right-visible.left>=std::min(80L,width)&&visible.bottom-visible.top>=(height+1)/2;
    }
    return !title.reachable;
}
bool TitleIsReachable(HWND parent,RECT bounds){
    bounds.bottom=std::min(bounds.bottom,bounds.top+18);
    MapWindowPoints(parent,HWND_DESKTOP,reinterpret_cast<POINT*>(&bounds),2);
    TitleVisibility title{bounds};
    EnumDisplayMonitors(nullptr,&bounds,CheckTitleVisibility,reinterpret_cast<LPARAM>(&title));
    return title.reachable;
}
RECT DefaultPanelBounds(RECT area,bool supervisor){
    const LONG width=area.right-area.left,height=area.bottom-area.top;
    const LONG panelWidth=std::min(width,std::clamp(width-90,260L,supervisor?1050L:780L));
    const LONG panelHeight=std::min(height,std::clamp(height-30,380L,760L));
    const LONG x=area.left+std::min(85L,width-panelWidth),y=area.top+std::min(25L,height-panelHeight);
    return {x,y,x+panelWidth,y+panelHeight};
}
RECT FitPanelBounds(RECT current,RECT area){
    const LONG width=std::min(current.right-current.left,area.right-area.left);
    const LONG height=std::min(current.bottom-current.top,area.bottom-area.top);
    const LONG x=std::clamp(current.left,area.left,area.right-width);
    const LONG y=std::clamp(current.top,area.top,area.bottom-height);
    return {x,y,x+width,y+height};
}
const wchar_t* WindowClass=L"SAAMANNativeWindow";
std::wstring Wide(const std::string& text){const int size=MultiByteToWideChar(CP_UTF8,0,text.data(),static_cast<int>(text.size()),nullptr,0);std::wstring result(size,L'\0');MultiByteToWideChar(CP_UTF8,0,text.data(),static_cast<int>(text.size()),result.data(),size);return result;}
std::string Narrow(const wchar_t* text){if(!text)return {};const int size=WideCharToMultiByte(CP_UTF8,0,text,-1,nullptr,0,nullptr,nullptr);std::string result(size,'\0');WideCharToMultiByte(CP_UTF8,0,text,-1,result.data(),size,nullptr,nullptr);if(!result.empty())result.pop_back();return result;}
std::string Decode(std::string text){std::string result;for(size_t i=0;i<text.size();++i){if(text[i]=='%'&&i+2<text.size()){const auto hex=text.substr(i+1,2);char* end=nullptr;const long value=strtol(hex.c_str(),&end,16);if(end&&*end==0){result+=static_cast<char>(value);i+=2;continue;}}result+=text[i]=='+'?' ':text[i];}return result;}
std::string Parameter(const std::string& url,const std::string& name){const auto start=url.find('?');if(start==std::string::npos)return {};size_t pos=start+1;while(pos<url.size()){const auto end=url.find('&',pos);const auto part=url.substr(pos,end==std::string::npos?end:end-pos);const auto equal=part.find('=');if(Decode(part.substr(0,equal))==name)return equal==std::string::npos?"":Decode(part.substr(equal+1));if(end==std::string::npos)break;pos=end+1;}return {};}
bool Trusted(const std::wstring& url){return url.rfind(L"https://saaman.local/",0)==0;}
}
struct Host::Impl {
    struct Window:std::enable_shared_from_this<Window>{
        Impl& host;bool supervisor=false,auth=false,floating=false,floatingVisible=false,completed=false,destroying=false,smokeStarted=false,zoomReady=false;
        HostUiOcclusion hostOcclusion;
        unsigned surfaceId=0;bool surfaceDirty=true,capturing=false,surfaceReady=false;long long captureAt=0,lastInputAt=0;
        std::string floatingKey;std::weak_ptr<Window> floatingOwner;
        ComPtr<ICoreWebView2NewWindowRequestedEventArgs> openArgs;ComPtr<ICoreWebView2Deferral> openDeferral;
        HWND hwnd=nullptr;ComPtr<ICoreWebView2Controller> controller;ComPtr<ICoreWebView2> browser;ComPtr<ICoreWebView2Environment> environment;
        bool dragging=false,resizing=false;POINT dragStart{};RECT dragRect{},previousBounds{};bool havePreviousBounds=false;
        std::weak_ptr<Window> authOwner;int authRequest=0;std::string authUrl,redirect,state;
        explicit Window(Impl& owner,bool admin):host(owner),supervisor(admin),surfaceId(++owner.surfaceSerial){}
        bool RequestedVisible()const{return floating?floatingVisible:host.visible[supervisor?1:0].load();}
        void SyncSurface(){
            if(auth||!host.context->sdkSurfaces||!hwnd)return;
            RECT rect{};GetWindowRect(hwnd,&rect);MapWindowPoints(HWND_DESKTOP,host.parent,reinterpret_cast<POINT*>(&rect),2);
            std::lock_guard lock(host.surfaceMutex);auto& surface=host.surfaces[surfaceId];surface.id=surfaceId;surface.order=++host.surfaceOrder;surface.bounds=rect;surface.visible=RequestedVisible()&&!destroying;surface.supervisor=supervisor;surface.resizeGrip=floating?0:static_cast<int>(std::ceil(22*host.uiZoom));surfaceDirty=true;
        }
        void CaptureSurface(){
            if(auth||!host.context->sdkSurfaces||!browser||!surfaceReady||!RequestedVisible()||!surfaceDirty||capturing||Now()-captureAt<(Now()-lastInputAt<300?33:100))return;
            surfaceDirty=false;capturing=true;captureAt=Now();ComPtr<IStream> stream;if(FAILED(CreateStreamOnHGlobal(nullptr,TRUE,&stream))){capturing=false;return;}
            std::weak_ptr<Window> weak=shared_from_this();
            const auto result=browser->CapturePreview(COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG,stream.Get(),Callback<ICoreWebView2CapturePreviewCompletedHandler>([weak,stream](HRESULT error)->HRESULT{
                auto self=weak.lock();if(!self)return S_OK;self->capturing=false;if(self->destroying)return S_OK;
                RadarSurface frame;if(SUCCEEDED(error)&&DecodeRadarSurface(stream.Get(),frame)){
                    {std::lock_guard lock(self->host.surfaceMutex);auto& surface=self->host.surfaces[self->surfaceId];surface.width=frame.width;surface.height=frame.height;surface.pixels=std::move(frame.pixels);}
                    self->host.MarkRadarDirty();
                }else self->surfaceDirty=true;
                return S_OK;
            }).Get());if(FAILED(result)){capturing=false;surfaceDirty=true;}
        }
        void DispatchInput(Json data){
            if(!browser||!RequestedVisible()||destroying)return;
            lastInputAt=Now();
            if(data.value("type",std::string())=="wheel"&&data.value("ctrl",false)){host.ShareZoom(std::clamp(host.uiZoom+(data.value("delta",0)<0?.1:-.1),.25,5.0));return;}
            RECT rect{};GetWindowRect(hwnd,&rect);MapWindowPoints(HWND_DESKTOP,host.parent,reinterpret_cast<POINT*>(&rect),2);data["x"]=data.at("x").get<int>()-rect.left;data["y"]=data.at("y").get<int>()-rect.top;
            browser->ExecuteScript(Wide("window.__SAAMAN_SDK_INPUT__?.("+data.dump()+")").c_str(),nullptr);surfaceDirty=true;
        }
        void Reply(int id,const Json& result,bool ok=true,int status=200,const std::string& error=""){
            if(!browser)return;const auto message=Wide(Json({{"id",id},{"ok",ok},{"result",result},{"status",status},{"error",error}}).dump());browser->PostWebMessageAsJson(message.c_str());
        }
        void FitRadar(bool reset=false){
            if(auth||!hwnd||IsRectEmpty(&host.radar))return;
            RECT current{};
            if(!GetWindowRect(hwnd,&current))return;
            MapWindowPoints(HWND_DESKTOP,host.parent,reinterpret_cast<POINT*>(&current),2);

            RECT bounds=reset?DefaultPanelBounds(host.visibleRadar,supervisor):FitPanelBounds(current,host.radar);
            // EuroScope can span displays. Leave the pane in place if its title
            // can still be grabbed on any monitor intersecting the radar.
            if(!reset&&!host.context->test&&!TitleIsReachable(host.parent,bounds))bounds=FitPanelBounds(current,host.visibleRadar);
            if(EqualRect(&bounds,&current))return;

            dragging=false;resizing=false;
            if(GetCapture()==hwnd)ReleaseCapture();
            SetWindowPos(hwnd,nullptr,bounds.left,bounds.top,bounds.right-bounds.left,bounds.bottom-bounds.top,SWP_NOZORDER|SWP_NOACTIVATE);
        }
        void MoveFrame(POINT cursor){
            const auto area=host.radar;
            const LONG dx=cursor.x-dragStart.x,dy=cursor.y-dragStart.y;
            LONG width=dragRect.right-dragRect.left,height=dragRect.bottom-dragRect.top,x=dragRect.left,y=dragRect.top;
            if(resizing){
                const LONG availableWidth=area.right-x,availableHeight=area.bottom-y;
                width=std::min(availableWidth,std::max(260L,width+dx));
                height=std::min(availableHeight,std::max(380L,height+dy));
            }else{
                x=std::max(area.left,std::min(x+dx,area.right-width));
                y=std::max(area.top,std::min(y+dy,area.bottom-height));
            }
            SetWindowPos(hwnd,HWND_TOP,x,y,width,height,SWP_NOACTIVATE|SWP_NOCOPYBITS);
        }
        void Create(bool show=true){
            if(!auth){
                if(!IsWindow(host.parent)){destroying=true;return;}
                hostOcclusion.Bind(host.parent);
                const auto bounds=DefaultPanelBounds(host.visibleRadar,supervisor);
                hwnd=CreateWindowExW(WS_EX_NOPARENTNOTIFY,WindowClass,supervisor?L"SAAMAN SUPERVISION":L"AMAN",WS_CHILD|WS_CLIPCHILDREN|WS_CLIPSIBLINGS,bounds.left,bounds.top,bounds.right-bounds.left,bounds.bottom-bounds.top,host.parent,nullptr,host.module,this);
                if(!floating){host.panels[supervisor?1:0].store(hwnd);host.visible[supervisor?1:0].store(hwnd!=nullptr&&show);}
            }else{
            HWND owner=GetForegroundWindow();DWORD pid=0;GetWindowThreadProcessId(owner,&pid);if(pid!=GetCurrentProcessId())owner=nullptr;
            else owner=GetAncestor(owner,GA_ROOTOWNER);
            hwnd=CreateWindowExW(0,WindowClass,auth?L"SAAMAN · VATSIM sign in":supervisor?L"SAAMAN · ESSA supervision":L"SAAMAN · ESSA arrivals",WS_OVERLAPPEDWINDOW,CW_USEDEFAULT,CW_USEDEFAULT,supervisor?1100:820,auth?780:820,owner,nullptr,host.module,this);
            }
            if(!hwnd)return;
            ShowWindow(hwnd,host.context->test||!show||!auth&&host.context->sdkSurfaces?SW_HIDE:SW_SHOW);SyncSurface();
            if(floating){InitializeController();return;}
            std::weak_ptr<Window> weak=shared_from_this();
            auto options=Microsoft::WRL::Make<CoreWebView2EnvironmentOptions>();
            options->put_AdditionalBrowserArguments(L"--disable-gpu --disable-gpu-compositing");
            const HRESULT started=CreateCoreWebView2EnvironmentWithOptions(nullptr,host.context->profile.c_str(),options.Get(),Callback<ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler>([weak](HRESULT error,ICoreWebView2Environment* env)->HRESULT{
                auto self=weak.lock();if(!self||self->destroying)return S_OK;
                if(FAILED(error)||!env){self->Fail(L"Microsoft WebView2 Runtime is required. Install it from Microsoft's WebView2 download page, then reopen SAAMAN.");return S_OK;}
                self->environment=env;self->InitializeController();return S_OK;
            }).Get());
            if(FAILED(started))Fail(L"WebView2 could not initialize. Check the Microsoft WebView2 Runtime installation.");
        }
        void InitializeController(){
            std::weak_ptr<Window> weak=shared_from_this();
            environment->CreateCoreWebView2Controller(hwnd,Callback<ICoreWebView2CreateCoreWebView2ControllerCompletedHandler>([weak](HRESULT code,ICoreWebView2Controller* control)->HRESULT{
                    auto window=weak.lock();if(!window||window->destroying)return S_OK;
                    if(FAILED(code)||!control){window->Fail(L"The embedded AMAN window could not be created.");return S_OK;}
                    window->controller=control;ComPtr<ICoreWebView2Controller2> opaque;if(SUCCEEDED(control->QueryInterface(IID_PPV_ARGS(&opaque))))opaque->put_DefaultBackgroundColor({255,73,80,85});control->get_CoreWebView2(&window->browser);window->Setup();window->Present(window->floating?false:window->auth||window->host.visible[window->supervisor?1:0].load());
                    if(window->floating){window->openArgs->put_NewWindow(window->browser.Get());window->openArgs->put_Handled(TRUE);window->openDeferral->Complete();window->openArgs.Reset();window->openDeferral.Reset();}
                    return S_OK;
                }).Get());
        }
        void Fail(const wchar_t* message){if(openDeferral){openArgs->put_Handled(TRUE);openDeferral->Complete();openDeferral.Reset();openArgs.Reset();}SetWindowTextW(hwnd,message);if(host.context->test){std::ofstream(host.context->directory/L"host-test-failure.txt")<<Narrow(message);SetEvent(host.testDone);}else MessageBoxW(hwnd,message,L"SAAMAN",MB_ICONERROR|MB_OK);}
        void ApplyZoom(double zoom){
            if(auth||!controller)return;
            surfaceDirty=true;SyncSurface();
            double prior=1;controller->get_ZoomFactor(&prior);if(std::abs(prior-zoom)>0.000001)controller->put_ZoomFactor(zoom);
            if(browser)browser->ExecuteScript(L"window.dispatchEvent(new Event('saaman-zoom'))",nullptr);
        }
        int FloatingPixels(const Json& data,const char* field,double fallback){
            const double scale=data.value("scale",1.0),value=data.value(field,fallback);
            if(!std::isfinite(scale)||scale<0.1||scale>10||!std::isfinite(value)||std::abs(value)>20000)throw RequestError(400,"Invalid submenu dimensions");
            return static_cast<int>(std::ceil(value*scale));
        }
        void Bounds(){if(controller&&hwnd){RECT rect;GetClientRect(hwnd,&rect);controller->put_Bounds(rect);}}
        void Present(bool show){
            if(!hwnd)return;
            if(show)FitRadar();
            if(!show&&!auth&&!floating&&!supervisor){host.ClearAircraftHover();if(browser)browser->PostWebMessageAsJson(L"{\"event\":\"aircraft-hover-reset\"}");}
            if(floating)floatingVisible=show;
            if(!show&&!auth&&!floating)for(const auto& child:host.windows)if(child->floating&&child->floatingOwner.lock().get()==this&&!child->destroying){child->Present(false);if(browser){const auto event=Wide(Json({{"event","floating-close"},{"key",child->floatingKey}}).dump());browser->PostWebMessageAsJson(event.c_str());}}
            if(controller){Bounds();controller->put_IsVisible(show&&(host.context->sdkSurfaces||!host.hostUiBusy)?TRUE:FALSE);controller->NotifyParentWindowPositionChanged();}
            const bool wasVisible=IsWindowVisible(hwnd)!=FALSE;
            ShowWindow(hwnd,show&&!host.hostUiBusy&&!host.context->test&&(auth||!host.context->sdkSurfaces)?SW_SHOW:SW_HIDE);SyncSurface();if(host.context->sdkSurfaces)host.MarkRadarDirty();
            if(!auth&&wasVisible!=show)host.MarkRadarDirty();
            if(show){SetWindowPos(hwnd,HWND_TOP,0,0,0,0,SWP_NOMOVE|SWP_NOSIZE|SWP_NOACTIVATE|SWP_FRAMECHANGED);RedrawWindow(hwnd,nullptr,nullptr,RDW_INVALIDATE|RDW_ALLCHILDREN|RDW_UPDATENOW);}
        }
        void Paint(){
            PAINTSTRUCT paint{};const HDC dc=BeginPaint(hwnd,&paint);RECT client;GetClientRect(hwnd,&client);
            DrawPanelChrome(dc,client,supervisor);EndPaint(hwnd,&paint);
        }
        void Setup(){
            Bounds();ComPtr<ICoreWebView2Settings> settings;browser->get_Settings(&settings);settings->put_IsStatusBarEnabled(FALSE);settings->put_AreDevToolsEnabled(FALSE);settings->put_AreDefaultContextMenusEnabled(FALSE);
            std::weak_ptr<Window> weak=shared_from_this();EventRegistrationToken token{};
            if(!auth){
                if(host.zoomInitialized)ApplyZoom(host.uiZoom);
                controller->add_ZoomFactorChanged(Callback<ICoreWebView2ZoomFactorChangedEventHandler>([weak](ICoreWebView2Controller* control,IUnknown*)->HRESULT{
                    if(auto self=weak.lock())if(!self->destroying&&self->zoomReady){double zoom=1;control->get_ZoomFactor(&zoom);self->host.ShareZoom(zoom);}return S_OK;
                }).Get(),&token);
            }
            if(!auth){
                browser->AddScriptToExecuteOnDocumentCreated(SdkInputScript,nullptr);
                browser->AddWebResourceRequestedFilter(L"https://saaman.local/*",COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL);
                browser->add_WebResourceRequested(Callback<ICoreWebView2WebResourceRequestedEventHandler>([weak](ICoreWebView2*,ICoreWebView2WebResourceRequestedEventArgs* args)->HRESULT{
                    auto self=weak.lock();if(!self||self->destroying)return S_OK;
                    ComPtr<ICoreWebView2WebResourceRequest> request;args->get_Request(&request);LPWSTR uri=nullptr;request->get_Uri(&uri);std::wstring url=uri?uri:L"";CoTaskMemFree(uri);
                    if(!Trusted(url))return S_OK;std::string path=Narrow(url.c_str()+std::wstring(L"https://saaman.local").size());const auto query=path.find_first_of("?#");if(query!=std::string::npos)path.resize(query);if(path=="/")path="/index.html";
                    const EmbeddedAsset* asset=nullptr;for(const auto& entry:EmbeddedAssets)if(path==entry.path){asset=&entry;break;}
                    ComPtr<IStream> stream;std::wstring headers=L"Cache-Control: no-store\r\n";
                    if(asset){const HRSRC resource=FindResourceW(self->host.module,MAKEINTRESOURCEW(asset->id),RT_RCDATA);const HGLOBAL loaded=LoadResource(self->host.module,resource);const DWORD size=SizeofResource(self->host.module,resource);stream.Attach(SHCreateMemStream(static_cast<const BYTE*>(LockResource(loaded)),size));headers+=L"Content-Type: "+Wide(asset->mime)+L"\r\n";}
                    else{const std::string missing="Resource not found";stream.Attach(SHCreateMemStream(reinterpret_cast<const BYTE*>(missing.data()),static_cast<UINT>(missing.size())));headers+=L"Content-Type: text/plain\r\n";}
                    ComPtr<ICoreWebView2WebResourceResponse> response;self->environment->CreateWebResourceResponse(stream.Get(),asset?200:404,asset?L"OK":L"Not Found",headers.c_str(),&response);args->put_Response(response.Get());return S_OK;
                }).Get(),&token);
                browser->add_WebMessageReceived(Callback<ICoreWebView2WebMessageReceivedEventHandler>([weak](ICoreWebView2*,ICoreWebView2WebMessageReceivedEventArgs* args)->HRESULT{
                    auto self=weak.lock();if(!self||self->destroying)return S_OK;LPWSTR origin=nullptr;args->get_Source(&origin);const bool trusted=origin&&Trusted(origin);CoTaskMemFree(origin);if(!trusted)return S_OK;
                    LPWSTR raw=nullptr;args->get_WebMessageAsJson(&raw);const std::string message=Narrow(raw);CoTaskMemFree(raw);if(message.size()>8*1024*1024)return S_OK;
                    int id=0;
                    try{const Json request=Json::parse(message);id=request.at("id").get<int>();const auto method=request.at("method").get<std::string>();const Json data=request.value("data",Json::object());
                        if(method=="auth:open"){self->OpenAuth(id,data);return S_OK;}
                        if(method=="auth:user"){self->Reply(id,ReadVatsimUser(data));return S_OK;}
                        if(method=="host:surface-dirty"){self->surfaceDirty=true;return S_OK;}
                        if(method=="host:surface-cursor"){std::lock_guard lock(self->host.surfaceMutex);self->host.inputCursor=data.value("cursor",std::string());return S_OK;}
                        if(method=="host:surface-edit"){
                            if(self->host.context->sdkSurfaces&&self->RequestedVisible()){
                                if(data.value("kind",std::string())=="password"){
                                    if(!self->host.privateEditor)self->host.privateEditor=std::make_unique<PrivateEdit>();
                                    std::weak_ptr<Window> owner=self;const auto editToken=data.at("token");self->host.privateEditor->Show(self->host.module,GetAncestor(self->host.parent,GA_ROOT),[owner,editToken](std::wstring text){if(auto window=owner.lock())if(window->browser&&!window->destroying){const Json result{{"token",editToken},{"value",Narrow(text.c_str())}};window->browser->ExecuteScript(Wide("window.__SAAMAN_SDK_EDIT__?.("+result.dump()+")").c_str(),nullptr);SecureZeroMemory(text.data(),text.size()*sizeof(wchar_t));}});return S_OK;
                                }
                                Json editor=data;editor["window"]=self->surfaceId;RECT bounds{};GetWindowRect(self->hwnd,&bounds);MapWindowPoints(HWND_DESKTOP,self->host.parent,reinterpret_cast<POINT*>(&bounds),2);editor["origin"]={{"x",bounds.left},{"y",bounds.top}};
                                {std::lock_guard lock(self->host.surfaceMutex);self->host.editor=std::move(editor);}self->host.MarkRadarDirty();
                            }return S_OK;
                        }
                        if(method=="host:test-sdk-editor"&&self->host.context->test){
                            Json editor;{std::lock_guard lock(self->host.surfaceMutex);editor=self->host.editor;}
                            if(data.contains("value")&&editor.is_object())for(const auto& candidate:self->host.windows)if(candidate->surfaceId==editor.value("window",0u)&&candidate->browser){editor["value"]=data.at("value");candidate->browser->ExecuteScript(Wide("window.__SAAMAN_SDK_EDIT__?.("+editor.dump()+")").c_str(),nullptr);break;}
                            self->Reply(id,editor);return S_OK;
                        }
                        if(!self->auth&&!self->floating&&method.rfind("host:floating-",0)==0){
                            const auto key=data.at("key").get<std::string>();std::shared_ptr<Window> child;
                            for(const auto& candidate:self->host.windows)if(candidate->floating&&candidate->floatingKey==key&&candidate->floatingOwner.lock()==self&&!candidate->destroying){child=candidate;break;}
                            if(!child){if(method=="host:floating-hide"){self->Reply(id,true);return S_OK;}throw RequestError(400,"The submenu window is not ready");}
                            if(method=="host:floating-show"){
                                RECT origin{};GetWindowRect(self->hwnd,&origin);MapWindowPoints(HWND_DESKTOP,self->host.parent,reinterpret_cast<POINT*>(&origin),2);
                                const auto area=self->host.radar;const int width=std::clamp(self->FloatingPixels(data,"width",300),1,static_cast<int>(area.right-area.left)),height=std::clamp(self->FloatingPixels(data,"height",200),1,static_cast<int>(area.bottom-area.top));
                                RECT prior{};GetWindowRect(child->hwnd,&prior);MapWindowPoints(HWND_DESKTOP,self->host.parent,reinterpret_cast<POINT*>(&prior),2);
                                const bool preserve=data.value("preservePosition",false);
                                const int x=std::clamp(preserve?prior.left:origin.left+self->FloatingPixels(data,"x",20),area.left,area.right-width),y=std::clamp(preserve?prior.top:origin.top+self->FloatingPixels(data,"y",50),area.top,area.bottom-height);
                                SetWindowPos(child->hwnd,HWND_TOP,x,y,width,height,SWP_NOACTIVATE|SWP_NOCOPYBITS);child->Present(true);
                            }else if(method=="host:floating-size"){
                                RECT client{};GetClientRect(child->hwnd,&client);const auto area=self->host.radar;
                                const int width=std::clamp(self->FloatingPixels(data,"width",300),1,static_cast<int>(area.right-area.left)),height=std::clamp(self->FloatingPixels(data,"height",200),1,static_cast<int>(area.bottom-area.top));
                                if(width!=client.right||height!=client.bottom){RECT bounds{};GetWindowRect(child->hwnd,&bounds);MapWindowPoints(HWND_DESKTOP,self->host.parent,reinterpret_cast<POINT*>(&bounds),2);const int x=std::clamp(bounds.left,area.left,area.right-width),y=std::clamp(bounds.top,area.top,area.bottom-height);SetWindowPos(child->hwnd,HWND_TOP,x,y,width,height,SWP_NOACTIVATE|SWP_NOCOPYBITS);}
                            }else if(method=="host:floating-hide")child->Present(false);
                            else if(method=="host:floating-start"){
                                child->dragging=true;child->dragStart={data.at("x").get<LONG>(),data.at("y").get<LONG>()};GetWindowRect(child->hwnd,&child->dragRect);MapWindowPoints(HWND_DESKTOP,self->host.parent,reinterpret_cast<POINT*>(&child->dragRect),2);
                            }else if(method=="host:floating-move"||method=="host:floating-end"){
                                if(child->dragging){POINT cursor{data.at("x").get<LONG>(),data.at("y").get<LONG>()};const auto area=self->host.radar;const int width=child->dragRect.right-child->dragRect.left,height=child->dragRect.bottom-child->dragRect.top;
                                    const int x=std::clamp(child->dragRect.left+cursor.x-child->dragStart.x,area.left,area.right-width),y=std::clamp(child->dragRect.top+cursor.y-child->dragStart.y,area.top,area.bottom-height);SetWindowPos(child->hwnd,HWND_TOP,x,y,width,height,SWP_NOACTIVATE|SWP_NOCOPYBITS);}
                                if(method=="host:floating-end")child->dragging=false;
                            }else throw RequestError(400,"Unknown submenu operation");
                            self->Reply(id,true);return S_OK;
                        }
                        if(method=="host:test-zoom"&&self->host.context->test){
                            const auto key=data.value("key",std::string());auto target=self;
                            if(!key.empty())for(const auto& candidate:self->host.windows)if(candidate->floating&&candidate->floatingKey==key&&candidate->floatingOwner.lock()==self&&!candidate->destroying)target=candidate;
                            if(data.contains("factor")){const double factor=data.at("factor").get<double>();target->controller->put_ZoomFactor(factor);self->host.ShareZoom(factor);}
                            auto factors=Json::array();for(const auto& window:self->host.windows)if(!window->auth&&!window->destroying&&window->controller){double zoom=1;window->controller->get_ZoomFactor(&zoom);factors.push_back({{"window",window->floating?window->floatingKey:window->supervisor?"supervisor":"aman"},{"factor",zoom}});}
                            self->Reply(id,{{"factors",factors},{"zoom",self->host.uiZoom}});return S_OK;
                        }
                        if(method=="host:test-floating"&&self->host.context->test){
                            const auto key=data.at("key").get<std::string>();for(const auto& candidate:self->host.windows)if(candidate->floating&&candidate->floatingKey==key&&candidate->floatingOwner.lock()==self){
                                if(data.value("probeSizing",false)){
                                    RECT bounds{};GetWindowRect(candidate->hwnd,&bounds);
                                    WINDOWPOS resize{candidate->hwnd,HWND_TOP,0,0,bounds.right-bounds.left+20,bounds.bottom-bounds.top+20,SWP_NOMOVE|SWP_NOACTIVATE};
                                    SendMessageW(candidate->hwnd,WM_WINDOWPOSCHANGING,0,reinterpret_cast<LPARAM>(&resize));
                                    WINDOWPOS move{candidate->hwnd,HWND_TOP,10,10,bounds.right-bounds.left,bounds.bottom-bounds.top,SWP_NOACTIVATE};
                                    SendMessageW(candidate->hwnd,WM_WINDOWPOSCHANGING,0,reinterpret_cast<LPARAM>(&move));
                                    candidate->havePreviousBounds=false;
                                    self->Reply(id,{{"resizeRedrawAllowed",(resize.flags&SWP_NOREDRAW)==0},{"resizeDiscardsOldPixels",(resize.flags&SWP_NOCOPYBITS)!=0},{"moveDefersRedraw",(move.flags&SWP_NOREDRAW)!=0},{"moveDiscardsOldPixels",(move.flags&SWP_NOCOPYBITS)!=0}});return S_OK;
                                }
                                if(data.value("capture",false)){ComPtr<IStream> stream;const auto file=self->host.context->directory/Wide("floating-"+key+(data.value("informationCapture",false)?"-information":"")+".png");if(SUCCEEDED(SHCreateStreamOnFileEx(file.c_str(),STGM_CREATE|STGM_WRITE,FILE_ATTRIBUTE_NORMAL,TRUE,nullptr,&stream))){candidate->browser->CapturePreview(COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG,stream.Get(),Callback<ICoreWebView2CapturePreviewCompletedHandler>([stream,weak,id](HRESULT error)->HRESULT{if(auto owner=weak.lock())owner->Reply(id,SUCCEEDED(error));return S_OK;}).Get());return S_OK;}}
                                if(data.value("close",false))SendMessageW(candidate->hwnd,WM_CLOSE,0,0);
                                double zoom=1;candidate->controller->get_ZoomFactor(&zoom);RECT r{};GetWindowRect(candidate->hwnd,&r);MapWindowPoints(HWND_DESKTOP,self->host.parent,reinterpret_cast<POINT*>(&r),2);self->Reply(id,{{"zoom",zoom},{"x",r.left},{"y",r.top},{"width",r.right-r.left},{"height",r.bottom-r.top},{"visible",candidate->floatingVisible},{"parentIsRadar",GetParent(candidate->hwnd)==self->host.parent},{"dragging",candidate->dragging}});return S_OK;
                            }throw RequestError(400,"No submenu window");
                        }
                        if(self->floating)throw RequestError(403,"Submenus use their owning AMAN session");
                        if(method=="host:coordination"){
                            if(self->auth||self->supervisor)throw RequestError(403,"Coordination belongs to the AMAN worker");
                            if(!self->host.coordination)self->host.coordination=std::make_unique<CoordinationPopup>(self->host.module,self->host.context->test,self->host.context->sdkSurfaces);
                            auto notification=data;{std::lock_guard lock(self->host.context->mutex);if(self->host.context->telemetry.value("connectionType",0)==2)notification["message"]=nullptr;}
                            std::weak_ptr<Window> owner=self;
                            self->host.coordination->SetZoom(self->host.uiZoom);self->host.coordination->Update(GetAncestor(self->host.parent,GA_ROOT),notification,[owner](const std::string& messageId){
                                if(auto window=owner.lock())if(window->browser&&!window->destroying){const auto event=Wide(Json({{"event","coordination-ack"},{"messageId",messageId}}).dump());window->browser->PostWebMessageAsJson(event.c_str());}
                            });self->host.SyncCoordination();self->Reply(id,true);return S_OK;
                        }
                        if(method=="host:test-coordination"&&self->host.context->test){
                            if(data.contains("connectionType")){std::lock_guard lock(self->host.context->mutex);self->host.context->telemetry["connectionType"]=data.at("connectionType");}
                            if(!self->host.coordination)throw RequestError(400,"No coordination popup");
                            if(data.contains("hostUiAllowed"))self->host.coordination->AllowHostUi(data.at("hostUiAllowed").get<bool>());
                            if(data.value("capture",false))self->host.coordination->Capture(self->host.context->directory/L"coordination-preview.bmp");
                            self->Reply(id,self->host.coordination->Inspect(data.value("click",false)));return S_OK;
                        }
                        if(!self->auth&&method=="host:frame-close"){self->host.visible[self->supervisor?1:0].store(false);self->Present(false);self->Reply(id,true);return S_OK;}
                        if(!self->auth&&method=="host:frame-start"){
                            self->dragging=!data.value("resize",false);self->resizing=!self->dragging;
                            self->dragStart={data.at("x").get<LONG>(),data.at("y").get<LONG>()};GetWindowRect(self->hwnd,&self->dragRect);MapWindowPoints(HWND_DESKTOP,GetParent(self->hwnd),reinterpret_cast<POINT*>(&self->dragRect),2);self->Reply(id,true);return S_OK;
                        }
                        if(!self->auth&&(method=="host:frame-move"||method=="host:frame-end")){
                            if(self->dragging||self->resizing)self->MoveFrame({data.at("x").get<LONG>(),data.at("y").get<LONG>()});
                            if(method=="host:frame-end"){self->dragging=false;self->resizing=false;}
                            self->Reply(id,true);return S_OK;
                        }
                        if(method=="host:ready"){self->surfaceReady=true;self->Present(self->host.visible[self->supervisor?1:0].load());self->Reply(id,true);if(self->host.context->test){BOOL shown=FALSE;self->controller->get_IsVisible(&shown);std::ofstream(self->host.context->directory/(self->supervisor?L"supervisor-first-open.txt":L"aman-first-open.txt"))<<shown;if(self->supervisor)self->TestSupervisor();}self->Smoke();return S_OK;}
                        if(method=="host:test-supervisor"&&self->host.context->test){std::ofstream(self->host.context->directory/L"supervisor-frame.json")<<data.dump();self->Reply(id,true);return S_OK;}
                        if(method=="host:test-runways"&&self->host.context->test){std::lock_guard lock(self->host.context->mutex);self->host.context->telemetry["activeRunways"]={{"arrivals",Json::array({"ESSA/01R"})},{"departures",Json::array({"ESSA/01L"})}};self->host.context->telemetry["timestamp"]=Now();self->Reply(id,true);return S_OK;}
                        if(method=="host:test-operations"&&self->host.context->test){std::ofstream(self->host.context->directory/L"operations-ui.json")<<data.dump(2);self->Reply(id,true);return S_OK;}
                        if(method=="host:test-frame"&&self->host.context->test){
                            if(data.contains("width")){RECT prior{};GetWindowRect(self->hwnd,&prior);MapWindowPoints(HWND_DESKTOP,self->host.parent,reinterpret_cast<POINT*>(&prior),2);SetWindowPos(self->hwnd,HWND_TOP,prior.left,prior.top,data.at("width").get<int>(),data.value("height",static_cast<int>(prior.bottom-prior.top)),SWP_NOACTIVATE|SWP_NOCOPYBITS);}

                            const auto capture=data.value("capture",std::string());
                            if(capture=="insert"||capture=="swap"||capture=="compact"){
                                ComPtr<IStream> stream;const auto file=self->host.context->directory/Wide("placement-"+capture+".png");
                                if(FAILED(SHCreateStreamOnFileEx(file.c_str(),STGM_CREATE|STGM_WRITE,FILE_ATTRIBUTE_NORMAL,TRUE,nullptr,&stream)))throw RequestError(500,"Could not create preview capture");
                                const auto started=self->browser->CapturePreview(COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG,stream.Get(),Callback<ICoreWebView2CapturePreviewCompletedHandler>([stream,weak,id](HRESULT error)->HRESULT{if(auto owner=weak.lock())owner->Reply(id,SUCCEEDED(error));return S_OK;}).Get());
                                if(FAILED(started))throw RequestError(500,"Could not capture preview");return S_OK;
                            }
                            RECT rectangle{},bounds{};GetWindowRect(self->hwnd,&rectangle);MapWindowPoints(HWND_DESKTOP,GetParent(self->hwnd),reinterpret_cast<POINT*>(&rectangle),2);self->controller->get_Bounds(&bounds);self->Reply(id,{{"x",rectangle.left},{"y",rectangle.top},{"width",rectangle.right-rectangle.left},{"height",rectangle.bottom-rectangle.top},{"browserLeft",bounds.left},{"browserTop",bounds.top},{"dragging",self->dragging},{"resizing",self->resizing},{"visible",self->host.visible[self->supervisor?1:0].load()}});return S_OK;}
                        if(method=="host:aircraft-hover"&&!self->RequestedVisible()){self->host.ClearAircraftHover();self->Reply(id,!data.value("renew",false));return S_OK;}
                        const auto result=self->host.context->Request(method,data,self->supervisor);self->Reply(id,result);
                        if(method=="host:aircraft-hover")self->host.MarkRadarDirty();
                        if(method=="mode:set"&&result.value("changed",true)){if(self->host.coordination)self->host.coordination->Hide();for(const auto& other:self->host.windows)if(other.get()!=self.get()&&!other->auth&&other->browser)other->browser->Reload();}
                    }catch(const RequestError& error){self->Reply(id,Json(),false,error.status,error.what());}catch(const std::exception& error){self->Reply(id,Json(),false,400,error.what());}return S_OK;
                }).Get(),&token);
            }
            browser->add_NavigationStarting(Callback<ICoreWebView2NavigationStartingEventHandler>([weak](ICoreWebView2*,ICoreWebView2NavigationStartingEventArgs* args)->HRESULT{
                auto self=weak.lock();if(!self)return S_OK;LPWSTR raw=nullptr;args->get_Uri(&raw);const std::wstring uri=raw?raw:L"";CoTaskMemFree(raw);
                if(!self->auth){self->zoomReady=false;if(!Trusted(uri)&&uri!=L"about:blank")args->put_Cancel(TRUE);else if(!self->floating){if(!self->supervisor)self->host.ClearAircraftHover();for(const auto& child:self->host.windows)if(child->floating&&child->floatingOwner.lock()==self&&child->hwnd)DestroyWindow(child->hwnd);}return S_OK;}
                const std::string url=Narrow(uri.c_str());
                if(url.rfind(self->redirect+"?",0)==0){args->put_Cancel(TRUE);const auto received=Parameter(url,"state"),code=Parameter(url,"code");
                    if(auto owner=self->authOwner.lock()){if(received==self->state&&!code.empty())owner->Reply(self->authRequest,{{"code",code},{"state",received}});else owner->Reply(self->authRequest,Json(),false,401,"VATSIM sign-in failed or state did not match");}
                    self->completed=true;PostMessageW(self->hwnd,CloseAuth,0,0);return S_OK;}
                if(uri.rfind(L"https://auth.vatsim.net/",0)!=0&&uri.rfind(L"https://auth-dev.vatsim.net/",0)!=0&&uri!=L"about:blank")args->put_Cancel(TRUE);return S_OK;
            }).Get(),&token);
            browser->add_NewWindowRequested(Callback<ICoreWebView2NewWindowRequestedEventHandler>([weak](ICoreWebView2*,ICoreWebView2NewWindowRequestedEventArgs* args)->HRESULT{
                auto self=weak.lock();if(!self)return S_OK;args->put_Handled(TRUE);
                LPWSTR raw=nullptr;args->get_Uri(&raw);const std::string uri=Narrow(raw);CoTaskMemFree(raw);
                if(self->auth||self->floating||self->supervisor||uri.rfind("https://saaman.local/floating.html?key=",0)!=0)return S_OK;
                const auto key=Parameter(uri,"key");if(key!="dialog"&&key!="menu"&&key!="global")return S_OK;
                auto child=std::make_shared<Window>(self->host,false);child->floating=true;child->floatingKey=key;child->floatingOwner=self;child->environment=self->environment;child->openArgs=args;args->GetDeferral(&child->openDeferral);self->host.windows.push_back(child);child->Create(false);return S_OK;
            }).Get(),&token);
            browser->add_NavigationCompleted(Callback<ICoreWebView2NavigationCompletedEventHandler>([weak](ICoreWebView2*,ICoreWebView2NavigationCompletedEventArgs*)->HRESULT{
                if(auto self=weak.lock())if(!self->auth){if(!self->host.zoomInitialized){double zoom=1;self->controller->get_ZoomFactor(&zoom);self->host.ShareZoom(zoom);}else self->ApplyZoom(self->host.uiZoom);self->zoomReady=true;if(self->floating)self->surfaceReady=true;if(!self->floating)self->Present(self->host.visible[self->supervisor?1:0].load());}return S_OK;
            }).Get(),&token);
            browser->add_WindowCloseRequested(Callback<ICoreWebView2WindowCloseRequestedEventHandler>([weak](ICoreWebView2*,IUnknown*)->HRESULT{if(auto self=weak.lock())PostMessageW(self->hwnd,WM_CLOSE,0,0);return S_OK;}).Get(),&token);
            if(!floating)browser->Navigate(auth?Wide(authUrl).c_str():supervisor?L"https://saaman.local/index.html?view=supervisor":L"https://saaman.local/index.html?view=aman");
        }
        void OpenAuth(int request,const Json& data){
            const auto url=data.at("url").get<std::string>(),callback=data.at("redirect").get<std::string>(),nonce=data.at("state").get<std::string>();
            if((url.rfind("https://auth.vatsim.net/oauth/authorize?",0)!=0&&url.rfind("https://auth-dev.vatsim.net/oauth/authorize?",0)!=0)||
                (callback!="https://vatiris.se/"&&callback!="https://vatiris.se/login"&&callback!="http://localhost:5173/login")||nonce.size()<16||nonce.size()>128||Parameter(url,"state")!=nonce||Parameter(url,"redirect_uri")!=callback)throw RequestError(400,"Untrusted sign-in request");
            auto window=std::make_shared<Window>(host,false);window->auth=true;window->authOwner=shared_from_this();window->authRequest=request;window->authUrl=url;window->redirect=callback;window->state=nonce;host.windows.push_back(window);window->Create();
        }
        void TestSupervisor(){
            browser->ExecuteScript(LR"JS((async()=>{
                const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));let id=960000;
                const rpc=(method,data={})=>new Promise(resolve=>{const serial=++id;const listener=e=>{if(e.data.id===serial){window.chrome.webview.removeEventListener('message',listener);resolve(e.data.result)}};window.chrome.webview.addEventListener('message',listener);window.chrome.webview.postMessage({id:serial,method,data})});
                const result={ok:false};try{
                    await wait(150);const title=document.querySelector('.frame-title'),rect=title.getBoundingClientRect();
                    result.uncovered=document.elementFromPoint(rect.left+20,rect.top+5)?.closest('.frame-title')===title;
                    if(!result.uncovered)throw Error('Supervisor content covers the frame');const before=await rpc('host:test-frame');
                    title.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,button:0,pointerId:95,screenX:100,screenY:100}));window.dispatchEvent(new PointerEvent('pointermove',{bubbles:true,pointerId:95,screenX:80,screenY:120}));window.dispatchEvent(new PointerEvent('pointerup',{bubbles:true,pointerId:95,screenX:80,screenY:120}));await wait(80);const after=await rpc('host:test-frame');
                    result.moved=after.x===before.x-20&&after.y===before.y+20;if(!result.moved)throw Error('Supervisor frame did not move');
                    document.querySelector('.frame-close').click();await wait(80);result.closed=!(await rpc('host:test-frame')).visible;if(!result.closed)throw Error('Supervisor close button did not hide the pane');result.ok=true;
                }catch(error){result.error=String(error)}await rpc('host:test-supervisor',result);
            })())JS",nullptr);
        }
        void Smoke(){
            if(!host.context->test||smokeStarted||supervisor)return;smokeStarted=true;
            std::weak_ptr<Window> weak=shared_from_this();
            browser->ExecuteScript(LR"JS((async()=>{
                const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));const result={ok:false};
const docs=()=>[document,...(window.__SAAMAN_FLOATING_DOCUMENTS__?.values()??[])];
                    const find=(selector)=>docs().map(d=>d.querySelector(selector)).find(Boolean);
                    const findAll=(selector)=>docs().flatMap(d=>[...d.querySelectorAll(selector)]);
                    let rpcId=980000;
                    const rpc=(method,data={})=>new Promise((resolve,reject)=>{const id=++rpcId;const listener=event=>{if(event.data.id===id){window.chrome.webview.removeEventListener('message',listener);event.data.ok?resolve(event.data.result):reject(Error(event.data.error))}};window.chrome.webview.addEventListener('message',listener);window.chrome.webview.postMessage({id,method,data})});
                    const floatingReady=async(key,selector)=>{for(let attempt=0;attempt<200;attempt++){if(window.__SAAMAN_FLOATING_DOCUMENTS__?.get(key)?.querySelector(selector)){await wait(100);return}await wait(50)}throw Error('Floating surface not ready: '+key)};
                                    try{
                    await wait(200);
                    const frameTitle=find('.frame-title');result.embeddedBorder=frameTitle?.innerText==='AMAN'&&frameTitle.getBoundingClientRect().height>=17&&find('.frame-resize')!==null;if(!result.embeddedBorder)throw Error('Embedded TopSky frame missing');
                    const inspectFrame=()=>new Promise(resolve=>{const listener=event=>{if(event.data.id===999998){window.chrome.webview.removeEventListener('message',listener);resolve(event.data.result)}};window.chrome.webview.addEventListener('message',listener);window.chrome.webview.postMessage({id:999998,method:'host:test-frame',data:{}})});const frameBefore=await inspectFrame();

                    frameTitle.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,button:0,pointerId:91,screenX:100,screenY:100}));window.dispatchEvent(new PointerEvent('pointermove',{bubbles:true,pointerId:91,screenX:130,screenY:120}));window.dispatchEvent(new PointerEvent('pointerup',{bubbles:true,pointerId:91,screenX:130,screenY:120}));await wait(80);
                    const grip=find('.frame-resize');grip.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,button:0,pointerId:92,screenX:800,screenY:800}));window.dispatchEvent(new PointerEvent('pointermove',{bubbles:true,pointerId:92,screenX:820,screenY:820}));window.dispatchEvent(new PointerEvent('pointerup',{bubbles:true,pointerId:92,screenX:820,screenY:820}));await wait(80);const frameAfter=await inspectFrame();result.frameInput=frameAfter.x===frameBefore.x+30&&frameAfter.y===frameBefore.y+20&&frameAfter.width===frameBefore.width+20&&frameAfter.height===frameBefore.height+20&&!frameAfter.dragging&&!frameAfter.resizing&&frameAfter.browserLeft===0&&frameAfter.browserTop===0;if(!result.frameInput)throw Error('Native move/resize or browser bounds did not follow the embedded frame');
                    const overview=find('.time-overview');for(let step=0;step<8;step++)overview.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowUp',bubbles:true}));await wait(60);
                    const ticks=[...findAll('.timeline-column .tick')],area=find('.time-area');result.minuteSpacingCallsign=Math.abs(Math.abs(parseFloat(ticks[1].style.top)-parseFloat(ticks[0].style.top))-23)<0.1;if(!result.minuteSpacingCallsign)throw Error('Minute spacing must be 23 pixels, approximately one callsign row');result.noDiagonalConnectors=!find('.time-anchors line');if(!result.noDiagonalConnectors)throw Error('Diagonal label connectors must be absent');
                    const controllerData=await new Promise(resolve=>{const listener=event=>{if(event.data.id===999997){window.chrome.webview.removeEventListener('message',listener);resolve(event.data.result)}};window.chrome.webview.addEventListener('message',listener);window.chrome.webview.postMessage({id:999997,method:'telemetry:get',data:{}})});
                    const views=[...findAll('.view-buttons button')].map(b=>b.innerText);
                    result.controllerViews=views.includes('Runway')&&views.includes('FLOW')&&(controllerData.source==='ESSA_W_APP'?views.includes('ARR-W')&&!views.includes('ACC'):controllerData.source==='ESSA_E_APP'?!views.includes('ACC')&&!views.includes('ARR-W'):views.includes('ACC'));
                    if(!result.controllerViews)throw Error('Controller-specific feeder button or unfiltered Runway/FLOW views incorrect');
                    if(typeof CompressionStream!=='undefined'&&typeof DecompressionStream!=='undefined'){
                        const raw=JSON.stringify({checkpoint:'native-codec-check '.repeat(2000)});
                        const encoded=await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
                        const decoded=await new Response(new Blob([encoded]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
                        result.publicationCompression=decoded===raw&&encoded.byteLength<raw.length/5;if(!result.publicationCompression)throw Error('Native browser publication compression failed');
                    }else result.publicationCompression='uncompressed-fallback';
                    const flight=find('.flight[data-callsign]');if(!flight)throw Error('No mock arrival');
                    const boundaryGap=find('[data-gap="layout-boundary"]');if(boundaryGap){
                        const box=boundaryGap.getBoundingClientRect(),label=flight.getBoundingClientRect(),caption=boundaryGap.querySelector('.gap-handle.end span').getBoundingClientRect();
                        result.boundaryLabelAboveGap=label.bottom<=box.top-2&&caption.top>=box.top;
                        if(!result.boundaryLabelAboveGap)throw Error('Boundary aircraft label must be above the box; END caption must be inside');
                    }
                    let dragged=flight;
                    if(!boundaryGap){
                    const dragRect=flight.getBoundingClientRect(),dragX=dragRect.left+10,dragY=dragRect.top+5;
                    flight.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,button:0,pointerId:81,clientX:dragX,clientY:dragY}));
                    window.dispatchEvent(new PointerEvent('pointermove',{bubbles:true,buttons:1,pointerId:81,clientX:dragX,clientY:dragY+45}));
                    window.dispatchEvent(new PointerEvent('pointerup',{bubbles:true,button:0,pointerId:81,clientX:dragX,clientY:dragY+45}));await wait(350);
                    dragged=find('.flight[data-callsign]');result.reactiveDrag=!!dragged&&dragged.dataset.state!=='UNSTABLE';if(!result.reactiveDrag)throw Error('Reactive aircraft drag was not accepted');
                    }else result.reactiveDrag='separate-default-fixture';
                    // Captured drags must stop at the visible plot in both directions.
                    const strip=find('.timeline-strip'),plot=find('.time-area').getBoundingClientRect(),viewport=find('.horizontal-scroll').getBoundingClientRect();
                    const boxX=Math.min(viewport.right-10,Math.max(viewport.left+10,plot.left+plot.width/2+35)),boxY=(plot.top+plot.bottom)/2;
                    result.selectionBounds=true;
                    for(const direction of [-1,1]){
                        strip.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,button:0,pointerId:89,clientX:boxX,clientY:boxY}));
                        window.dispatchEvent(new PointerEvent('pointermove',{bubbles:true,buttons:1,pointerId:89,clientX:direction<0?viewport.left-500:viewport.right+500,clientY:direction<0?plot.top-500:plot.bottom+500}));await wait(20);
                        const box=find('.recompute-box')?.getBoundingClientRect();
                        result.selectionBounds&&=!!box&&box.left>=viewport.left-1&&box.right<=viewport.right+1&&box.top>=plot.top-1&&box.bottom<=plot.bottom+1;
                        window.dispatchEvent(new PointerEvent('pointercancel',{bubbles:true,pointerId:89}));await wait(20);
                    }
                    if(!result.selectionBounds)throw Error('Selection box escaped the visible timeline');
                    const checkTitleClose=title=>{const a=title.getBoundingClientRect(),b=title.querySelector('button').getBoundingClientRect();return b.top>=a.top&&b.bottom<=a.bottom&&Math.abs((a.top+a.bottom-b.top-b.bottom)/2)<=1;};
                    const rect=dragged.getBoundingClientRect();dragged.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,button:2,clientX:rect.left+5,clientY:rect.top+5}));await wait(0);find('.flight-menu .menu-title button')?.click();await wait(20);dragged.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,button:2,clientX:rect.left+5,clientY:rect.top+5}));await wait(80);result.rapidSubmenuReopen=true;
                    await floatingReady('menu','.flight-menu');const popup=find('.flight-menu');if(!popup)throw Error('Right-click menu missing');
                    result.menuCloseAligned=checkTitleClose(popup.querySelector('.menu-title'));if(!result.menuCloseAligned)throw Error('Menu close button is outside title bar');
                    const menuWindow=popup.ownerDocument.defaultView;popup.querySelector('.menu-title').dispatchEvent(new menuWindow.PointerEvent('pointerdown',{bubbles:true,button:0,pointerId:83,screenX:100,screenY:100}));menuWindow.dispatchEvent(new menuWindow.PointerEvent('pointermove',{bubbles:true,pointerId:83,screenX:-900,screenY:100}));menuWindow.dispatchEvent(new menuWindow.PointerEvent('pointerup',{bubbles:true,pointerId:83,screenX:-900,screenY:100}));await wait(80);const menuFrame=await rpc('host:test-floating',{key:'menu'});result.draggableMenu=menuFrame.parentIsRadar&&menuFrame.x===0&&!menuFrame.dragging;if(!result.draggableMenu)throw Error('Callsign menu cannot move outside AMAN');
                    const text=popup.innerText;for(const action of ['Refresh delay','Change ETA-FF','Maximum delay','Insert arrival','Insert closure','Insert gap'])if(!text.includes(action))throw Error('Missing action '+action);
                    result.removedMenus=!popup.querySelector('[data-menu=slot]')&&!text.includes('Extra flight');if(!result.removedMenus)throw Error('Removed callsign actions still present');
                    popup.querySelector('[data-menu=information]').click();await wait(80);
                    await floatingReady('dialog','[data-dialog=information]');
                    const info=find('[data-dialog=information]'),beforeDialog=await rpc('host:test-floating',{key:'dialog'});result.pointerDialog=beforeDialog.parentIsRadar&&beforeDialog.visible;if(!result.pointerDialog)throw Error('Information is not a separate radar-owned window');
                    result.floatingPaintPolicy=await rpc('host:test-floating',{key:'dialog',probeSizing:true});
                    if(!Object.values(result.floatingPaintPolicy).every(Boolean))throw Error('Submenu resize suppresses its first paint or move copies old pixels');
                    const title=info.querySelector('.dialog-title'),popWindow=info.ownerDocument.defaultView;
                    const boxOf=e=>{const r=e.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,scrollTop:e.scrollTop,scrollLeft:e.scrollLeft,scrollHeight:e.scrollHeight,display:e.ownerDocument.defaultView.getComputedStyle(e).display}};
                    result.informationLayout={viewport:[popWindow.innerWidth,popWindow.innerHeight],root:boxOf(info.ownerDocument.getElementById('floating-root')),panel:boxOf(info),title:boxOf(title),table:boxOf(info.querySelector('table')),body:boxOf(info.ownerDocument.body)};
                    result.dialogCloseAligned=checkTitleClose(title);if(!result.dialogCloseAligned)throw Error('Information close button is outside title bar');
                    const topOfTitle=title.getBoundingClientRect();if(topOfTitle.top<0||topOfTitle.bottom>popWindow.innerHeight||topOfTitle.width<100)throw Error('Information title is clipped');

                    title.dispatchEvent(new popWindow.PointerEvent('pointerdown',{bubbles:true,button:0,pointerId:82,screenX:200,screenY:200}));popWindow.dispatchEvent(new popWindow.PointerEvent('pointermove',{bubbles:true,pointerId:82,screenX:-800,screenY:200}));popWindow.dispatchEvent(new popWindow.PointerEvent('pointerup',{bubbles:true,pointerId:82,screenX:-800,screenY:200}));await wait(100);
                    const afterDialog=await rpc('host:test-floating',{key:'dialog'});result.draggableDialog=afterDialog.x===0&&afterDialog.x<frameAfter.x&&!afterDialog.dragging;if(!result.draggableDialog)throw Error('Information cannot move outside AMAN');
                    result.shortRunwayHeader=[...info.querySelectorAll('th')].some(h=>/^(01[LR]|19[LR]|08|26)$/.test(h.innerText))&&![...info.querySelectorAll('th')].some(h=>/^Runway /.test(h.innerText));if(!result.shortRunwayHeader)throw Error('Information runway header was not shortened');
                    await rpc('host:test-floating',{key:'dialog',capture:true,informationCapture:true});
                    result.informationRows=findAll('.information-table tr').length;if(result.informationRows!==3)throw Error('Information layout must have three rows');
                    const infoTable=info.querySelector('.information-table'),infoScroll=info.querySelector('.information-scroll');
                    result.informationNoHorizontalScroll=info.ownerDocument.body.scrollWidth<=info.ownerDocument.documentElement.clientWidth+1&&infoTable.getBoundingClientRect().right<=popWindow.innerWidth+1&&!['auto','scroll'].includes(popWindow.getComputedStyle(infoScroll).overflowX);
                    if(!result.informationNoHorizontalScroll)throw Error('Information did not fit its full table without a horizontal scrollbar');
                    const infoOriginalZoom=await rpc('host:test-zoom');
                    for(const factor of [1.25,0.8,infoOriginalZoom.zoom]){
                        await rpc('host:test-zoom',{factor});let fit=false;
                        for(let attempt=0;attempt<30;attempt++){
                            await wait(100);
                            const box=infoTable.getBoundingClientRect(),frame=await rpc('host:test-floating',{key:'dialog'}),panel=info.getBoundingClientRect(),scale=popWindow.devicePixelRatio;
                            fit=Math.abs(frame.zoom-factor)<.01&&box.right<=popWindow.innerWidth+1&&info.ownerDocument.body.scrollWidth<=info.ownerDocument.documentElement.clientWidth+1&&Math.abs(frame.width-panel.width*scale)<=2&&Math.abs(frame.height-panel.height*scale)<=2;
                            if(fit)break;
                        }
                        if(!fit)throw Error('Information zoom clipped content or left old-size frame space');
                    }
                    result.informationZoomFits=true;
                    find('.dialog-title button').click();await wait(40);
                    flight.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,button:2,clientX:rect.left+5,clientY:rect.top+5}));await wait(40);
                    [...findAll('.flight-menu button')].find(b=>b.innerText.includes('Maximum delay')).click();await floatingReady('dialog','[data-dialog=maximum-delay]');
                    result.maximumDelayChoices=findAll('[data-dialog=maximum-delay] .submenu-choice').length;if(result.maximumDelayChoices!==6||find('[data-dialog=maximum-delay] select'))throw Error('Maximum delay must be direct choices');find('.dialog-title button').click();await wait(40);
                    flight.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,button:2,clientX:rect.left+5,clientY:rect.top+5}));await wait(40);[...findAll('.flight-menu button')].find(b=>b.innerText.includes('Insert gap')).click();await floatingReady('dialog','[data-dialog=relative-side]');
                    result.beforeAfterChoices=findAll('[data-dialog=relative-side] .submenu-choice').length;if(result.beforeAfterChoices!==2)throw Error('Before/after submenu missing');find('.dialog-title button').click();await wait(40);
                    find('.time-area').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,button:2,clientX:rect.left+5,clientY:rect.top+5}));await wait(40);find('[data-menu=add-flight]').click();await floatingReady('dialog','[data-dialog=insert]');
                    result.manualLists=findAll('.manual-flight-lists [role=listbox]').length;if(result.manualLists!==2)throw Error('Overshoot/Planned lists missing');
                    if(!boundaryGap){
                        const enter=(element,value)=>{element.value=value;element.dispatchEvent(new element.ownerDocument.defaultView.Event('input',{bubbles:true}))};
                        enter(find('[data-input=manual-callsign]'),'RESERVE_TEST');
                        enter(find('[data-dialog=insert] input[type=time]'),new Date(Date.now()+18*60000).toISOString().slice(11,16));
                        find('[data-action=insert-flight]').click();await wait(250);
                        const planFlight=async name=>(await rpc('plan:get')).snapshot.flights.find(f=>f.callsign===name);
                        let manual=find('.flight[data-callsign=RESERVE_TEST]');if(!manual)throw Error('Manual reservation missing');
                        const originalManual=await planFlight('RESERVE_TEST'),manualRect=manual.getBoundingClientRect(),x=manualRect.left+15,y=manualRect.top+manualRect.height/2;
                        manual.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,button:0,pointerId:85,clientX:x,clientY:y}));
                        window.dispatchEvent(new PointerEvent('pointermove',{bubbles:true,buttons:1,pointerId:85,clientX:x,clientY:y-46}));await wait(40);
                        const arrow=find('[data-placement=insert]');result.insertionArrow=arrow?.dataset.source==='RESERVE_TEST';if(!result.insertionArrow)throw Error('Insertion arrow missing');
                        await rpc('host:test-frame',{capture:'insert'});
                        window.dispatchEvent(new PointerEvent('pointerup',{bubbles:true,button:0,pointerId:85,clientX:x,clientY:y-46}));await wait(250);
                        const laterManual=await planFlight('RESERVE_TEST');result.manualLaterDrag=laterManual.sta===originalManual.sta+120000;if(!result.manualLaterDrag)throw Error('Manual flight snapped back instead of accepting a later time');
                        await wait(250);if((await planFlight('RESERVE_TEST')).sta!==laterManual.sta)throw Error('Manual flight time did not persist');
                        manual=find('.flight[data-callsign=RESERVE_TEST]');manual.click();await wait(30);
                        result.selectionHighlight=manual.classList.contains('selected')&&manual.getAttribute('aria-pressed')==='true'&&getComputedStyle(manual).borderTopColor==='rgb(240, 248, 255)'&&getComputedStyle(manual).backgroundColor!=='rgba(0, 0, 0, 0)';if(!result.selectionHighlight)throw Error('Selected aircraft highlight missing');
                        const area=manual.closest('.time-area'),m=manual.getBoundingClientRect(),clickX=area.getBoundingClientRect().left+area.getBoundingClientRect().width/2-30,clickY=m.top+m.height/2+23;
                        window.dispatchEvent(new PointerEvent('pointermove',{bubbles:true,clientX:clickX,clientY:clickY}));await wait(30);
                        const clickPreview=find('[data-placement=insert]');if(!clickPreview)throw Error('Selected aircraft hover arrow missing');const previewTime=Number(clickPreview.dataset.time);
                        area.dispatchEvent(new MouseEvent('click',{bubbles:true,clientX:clickX,clientY:clickY}));await wait(250);
                        const inserted=await planFlight('RESERVE_TEST');result.insertionTimes={preview:previewTime,inserted:inserted.sta,previous:laterManual.sta};/* The live clock can tick between hover and click. */result.selectionInsertion=Math.abs(inserted.sta-previewTime)<3000&&Math.abs(inserted.sta-(laterManual.sta-60000))<5000;if(!result.selectionInsertion)throw Error('Selected aircraft insertion click did not set the proposed time');
                        manual=find('.flight[data-callsign=RESERVE_TEST]');manual.click();await wait(30);
                        const live=find('.flight[data-callsign=SAAMAN_TEST]'),liveRect=live.getBoundingClientRect(),liveBefore=await planFlight('SAAMAN_TEST');
                        window.dispatchEvent(new PointerEvent('pointermove',{bubbles:true,clientX:liveRect.left+15,clientY:liveRect.top+liveRect.height/2}));await wait(30);
                        const swap=find('[data-placement=swap]');result.swapPreview=swap?.dataset.target==='SAAMAN_TEST'&&live.classList.contains('swap-target')&&getComputedStyle(live).borderTopColor==='rgb(255, 229, 122)';if(!result.swapPreview)throw Error('Swap icon or destination highlight missing');
                        await rpc('host:test-frame',{capture:'swap'});live.click();await wait(250);
                        const swappedManual=await planFlight('RESERVE_TEST'),swappedLive=await planFlight('SAAMAN_TEST');result.selectionSwap=swappedManual.order===liveBefore.order&&swappedLive.order===inserted.order&&swappedManual.sta===inserted.sta&&swappedLive.sta>=swappedLive.eta;if(!result.selectionSwap)throw Error('Clicking the swap destination did not exchange positions with feasible times');
                        const dragManual=find('.flight[data-callsign=RESERVE_TEST]'),dragTarget=find('.flight[data-callsign=SAAMAN_TEST]'),from=dragManual.getBoundingClientRect(),to=dragTarget.getBoundingClientRect();
                        dragManual.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,button:0,pointerId:86,clientX:from.left+15,clientY:from.top+from.height/2}));
                        window.dispatchEvent(new PointerEvent('pointermove',{bubbles:true,buttons:1,pointerId:86,clientX:to.left+15,clientY:to.top+to.height/2}));await wait(30);
                        if(!find('[data-placement=swap]'))throw Error('Drag swap preview missing');
                        window.dispatchEvent(new PointerEvent('pointerup',{bubbles:true,button:0,pointerId:86,clientX:to.left+15,clientY:to.top+to.height/2}));await wait(250);
                        result.dragSwap=(await planFlight('RESERVE_TEST')).order===inserted.order&&(await planFlight('SAAMAN_TEST')).order===liveBefore.order;if(!result.dragSwap)throw Error('Dropping onto another callsign did not swap positions');
                        window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
                        if(find('[data-placement]'))throw Error('Escape did not clear the placement indicator');
                    }else{find('.dialog-title button').click();await wait(40)}
                    find('[data-action=coordinations]').click();await floatingReady('menu','.coordination-menu');
                    result.coordinationChoices=findAll('.coordination-menu>button').length;if(result.coordinationChoices!==10)throw Error('Coordination menu mismatch');
                    find('[data-action=coordinations]').click();
                    // The coordination popup is owned by the radar frame,
                    // not constrained by the AMAN child pane or a second relay.
                    const notification={id:'popup-test',message:'Speed 230 kts for all arrivals to ESSA',sender:'other-instance',senderCallsign:'ESOS_1__CTR',at:Date.UTC(2026,9,13,12,34,56),acknowledgedBy:['other-instance']};
                    const receivedAcks=[],onAck=event=>receivedAcks.push(event.detail.id);window.addEventListener('saaman-coordination-ack',onAck);
                    await rpc('host:coordination',{message:notification,enabled:true,busy:false});
                    const separate=await rpc('host:test-coordination',{capture:true});
                    result.coordinationExternal=separate.topLevel&&separate.owned&&Math.abs(separate.x+separate.width/2-(separate.ownerX+separate.ownerWidth/2))<=1&&Math.abs(separate.y+separate.height/2-(separate.ownerY+separate.ownerHeight/2))<=1;
                    result.coordinationMetadata=separate.sender==='ESOS_1__CTR'&&separate.sent.includes('12:34:56 UTC')&&separate.message.at===notification.at;
                    if(!result.coordinationExternal||!result.coordinationMetadata)throw Error('Coordination popup position or sender/time incorrect');
                    result.coordinationLayout=separate.status===''&&Math.abs(separate.buttonCenterX-separate.clientCenterX)<=1;
                    result.coordinationTopSky=!separate.systemCaption&&separate.titleDraggable&&separate.width<=400*separate.dpi/96+1&&separate.height<=200*separate.dpi/96+1&&separate.buttonBottom<separate.height;if(!result.coordinationTopSky)throw Error('Coordination must have a compact draggable TopSky frame without a system caption');
                    if(!result.coordinationLayout)throw Error('Coordination button must be centered without receipt instructions');
                    const occludedCoordination=await rpc('host:test-coordination',{hostUiAllowed:false});if(occludedCoordination.message.id!==notification.id||!occludedCoordination.enabled)throw Error('Yielding to EuroScope discarded coordination');await rpc('host:test-coordination',{hostUiAllowed:true});result.coordinationHostYield=true;
                    await rpc('host:test-coordination',{click:true});await wait(50);await rpc('host:test-coordination',{click:true});await wait(50);
                    const awaiting=await rpc('host:test-coordination');result.coordinationAck=receivedAcks.length===1&&receivedAcks[0]===notification.id&&!awaiting.enabled&&awaiting.busy&&!awaiting.presented;
                    if(!result.coordinationAck)throw Error('Coordination acknowledgement did not forward exactly once');
                    await rpc('host:coordination',{message:notification,enabled:true,busy:false,status:'Connection interrupted; retry acknowledgement.'});
                    if(!(await rpc('host:test-coordination')).enabled)throw Error('Failed acknowledgement cannot be retried');
                    await rpc('host:coordination',{message:{...notification,id:'legacy-popup',senderCallsign:undefined},enabled:false,busy:false});
                    const legacy=await rpc('host:test-coordination');result.coordinationLegacy=legacy.sender.includes('older version')&&!legacy.enabled;
                    if(!result.coordinationLegacy)throw Error('Legacy sender must be unavailable, not the internal instance ID');
                    await rpc('host:coordination',{message:null});window.removeEventListener('saaman-coordination-ack',onAck);
                    if((await rpc('host:test-coordination')).message!==null)throw Error('Acknowledged coordination popup was not cleared');
                    await rpc('host:test-coordination',{connectionType:2});await rpc('host:coordination',{message:notification,enabled:true,busy:false});
                    if((await rpc('host:test-coordination')).message!==null)throw Error('Proxy instance duplicated the coordination popup');
                    await rpc('host:test-coordination',{connectionType:1});await rpc('host:coordination',{message:notification,enabled:true,busy:false});
                    if((await rpc('host:test-coordination')).message?.id!==notification.id)throw Error('Direct instance did not receive coordination');
                    await rpc('host:coordination',{message:null});result.coordinationPrimaryOnly=true;result.coordinationImmediateClose=true;
                    find('[data-action=rates]').click();await floatingReady('dialog','[data-dialog=rates]');
                    const rateSlider=find('[data-input=arrival-rate-slider]');result.rateBounds=rateSlider?.min==='6'&&rateSlider?.max==='60'&&rateSlider?.step==='1';if(!result.rateBounds)throw Error('Arrival rate must allow only 6–60 per hour');
                    const slider=find('[data-input=apply-time-slider]');slider.value='10';slider.dispatchEvent(new Event('input',{bubbles:true}));await wait(80);
                    const line=find('.change-time-marker.preview');if(!line||getComputedStyle(line).borderTopStyle!=='solid')throw Error('Draft time marker must be solid');
                    result.solidTimeMarker=true;find('.dialog-title button').click();
                    await rpc('host:test-runways');find('[data-action=configuration]').click();await floatingReady('dialog','[data-dialog=configuration]');
                    result.configurationCloseAligned=checkTitleClose(find('[data-dialog=configuration] .dialog-title'));if(!result.configurationCloseAligned)throw Error('Configuration close button is outside title bar');await rpc('host:test-floating',{key:'dialog',capture:true});
                    const sync=find('[data-action=sync-euroscope]');if(!sync||sync.disabled)throw Error('Sync EuroScope unavailable for the local sequencer');sync.click();await wait(500);
                    result.runwaySync=find('[data-input=arrival-runway]').value==='ESSA/01R'&&find('[data-input=departure-runway]').value==='ESSA/01L';
                    if(!result.runwaySync)throw Error('Sync EuroScope did not fill ARR/DEP selections');
                    find('[data-action=save-rates]').click();await wait(350);
                    if(!/01R\s*\/\s*01L/.test(find('[data-action=configuration]').innerText))throw Error('Apply did not update ARR/DEP selections');
                    // Saving an unchanged connection must not leave/reload the current pane.
                    [...findAll('.view-buttons button')].find(b=>b.innerText.includes('MAESTRO')).click();await wait(40);
                    await floatingReady('global','.global-menu');
                    [...findAll('.global-menu button')].find(b=>b.innerText.includes('Operation mode')).click();await wait(40);
                    await floatingReady('dialog','[data-dialog=setup]');
                    window.__saamanSaveCheck='same-document';
                    [...findAll('[data-dialog=setup] button')].find(b=>b.innerText==='Save connection').click();await wait(300);
                    result.saveConnectionKeepsPane=window.__saamanSaveCheck==='same-document'&&!find('[data-dialog=setup]')&&!!find('.flight[data-callsign]');
                    if(!result.saveConnectionKeepsPane)throw Error('Save connection left/reloaded the unchanged session');
                    find('[data-action=rates]').click();await floatingReady('dialog','[data-dialog=rates]');
                    await rpc('host:test-floating',{key:'dialog',close:true});await wait(100);result.nativeSubmenuClose=!find('[data-dialog=rates]');if(!result.nativeSubmenuClose)throw Error('Native close did not clear submenu state');
                    // Native zoom changes must propagate in either direction and fit
                    // both physical dimensions to the CSS panel, leaving no old-size box.
                    find('[data-action=configuration]').click();await floatingReady('dialog','[data-dialog=configuration]');
                    const sizeAtZoom=async factor=>{
                        const frame=await rpc('host:test-floating',{key:'dialog'}),panel=find('[data-dialog=configuration]'),rect=panel.getBoundingClientRect(),scale=panel.ownerDocument.defaultView.devicePixelRatio;
                        return {factor,frame,width:rect.width*scale,height:rect.height*scale,scale};
                    };
                    const originalZoom=await rpc('host:test-zoom');result.zoomSizing=[];
                    for(const [factor,key] of [[1.25,''],[0.8,'dialog'],[1,'']]){
                        const zoom=await rpc('host:test-zoom',{factor,key});await wait(250);
                        if(!zoom.factors.every(w=>Math.abs(w.factor-factor)<0.000001))throw Error('Window zoom levels diverged');
                        const sizing=await sizeAtZoom(factor);result.zoomSizing.push(sizing);
                        if(Math.abs(sizing.frame.width-sizing.width)>2||Math.abs(sizing.frame.height-sizing.height)>2)throw Error('Zoom left unused frame space around submenu');
                        if(factor===1.25)await rpc('host:test-floating',{key:'dialog',capture:true});
                    }
                    result.sharedZoom=true;result.zoomFitsContents=true;
                    await rpc('host:test-zoom',{factor:1.25});find('.dialog-title button').click();await wait(50);
                    find('[data-action=coordinations]').click();await floatingReady('menu','.coordination-menu');await wait(200);
                    const zoomedMenu=await rpc('host:test-floating',{key:'menu'}),menuPanel=find('.coordination-menu'),menuRect=menuPanel.getBoundingClientRect(),menuScale=menuPanel.ownerDocument.defaultView.devicePixelRatio;
                    result.reopenedZoom=zoomedMenu.zoom===1.25&&Math.abs(zoomedMenu.width-menuRect.width*menuScale)<=2&&Math.abs(zoomedMenu.height-menuRect.height*menuScale)<=2;
                    if(!result.reopenedZoom)throw Error('Reopened submenu did not inherit current zoom');
                    find('.coordination-menu .menu-title button').click();await wait(50);
                    await rpc('host:coordination',{message:notification,enabled:true,busy:false});const zoomedCoordination=await rpc('host:test-coordination');
                    result.coordinationZoom=zoomedCoordination.width===Math.round(340*zoomedCoordination.dpi/96)&&zoomedCoordination.dpi>96;if(!result.coordinationZoom)throw Error('Native coordination popup did not follow AMAN zoom');
                    await rpc('host:coordination',{message:null});await rpc('host:test-zoom',{factor:originalZoom.zoom});
                    const wideFrame=await rpc('host:test-frame'),wideFont=parseFloat(getComputedStyle(find('.view-buttons button')).fontSize);
                    await rpc('host:test-frame',{width:360});await wait(200);
                    const toolbar=find('.toolbar'),nav=find('.view-buttons'),navButtons=[...nav.querySelectorAll('button')],smallFont=parseFloat(getComputedStyle(navButtons[0]).fontSize),rows=new Set(navButtons.map(b=>Math.round(b.getBoundingClientRect().top)));
                    result.compactHeader={font:smallFont,wideFont,rows:rows.size,height:toolbar.getBoundingClientRect().height,overflow:toolbar.scrollWidth-toolbar.clientWidth};
                    if(smallFont>=wideFont||rows.size>2||toolbar.getBoundingClientRect().height>70||toolbar.scrollWidth>toolbar.clientWidth+1||navButtons.some(b=>b.scrollWidth>b.clientWidth+1))throw Error('Narrow header did not compact without clipping controls');
                    await rpc('host:test-frame',{capture:'compact'});await rpc('host:test-frame',{width:wideFrame.width,height:wideFrame.height});await wait(150);
                    result.headerRestores=parseFloat(getComputedStyle(find('.view-buttons button')).fontSize)===wideFont;if(!result.headerRestores)throw Error('Header did not restore at wider size');

                    result.emptyListsHidden=![...find('.view-buttons').querySelectorAll('button')].some(b=>/^(Desequenced|Missed Approach|Errors)\s+0$/.test(b.textContent.trim()));
                    result.thinHorizontalSlider=find('.horizontal-slider').getBoundingClientRect().height<=9;
                    result.horizontalEndMargin=Number(find('[aria-label="Scroll between timeline columns"]').max)>=192;
                    result.localNeverLive=!find('.live-indicator');
                    if(!result.emptyListsHidden||!result.thinHorizontalSlider||!result.horizontalEndMargin||!result.localNeverLive)throw Error('Compact controls or local LIVE status incorrect');
                    await rpc('host:test-frame',{width:260});await wait(200);const tinyNav=find('.view-buttons');
                    result.narrowPane=tinyNav.scrollWidth<=tinyNav.clientWidth+1&&find('.toolbar').scrollWidth<=find('.toolbar').clientWidth+1;
                    if(!result.narrowPane)throw Error('260px pane clips its controls');
                    await rpc('host:test-frame',{capture:'narrow'});await rpc('host:test-frame',{width:wideFrame.width,height:wideFrame.height});await wait(150);
                    if(window.__SAAMAN_HOST__.sdkSurfaces){
                        const sdkClick=el=>{const win=el.ownerDocument.defaultView,r=el.getBoundingClientRect(),s=win.devicePixelRatio||1,args={x:(r.left+r.width/2)*s,y:(r.top+r.height/2)*s,screenX:100,screenY:100,button:0};win.__SAAMAN_SDK_INPUT__({...args,type:'down'});win.__SAAMAN_SDK_INPUT__({...args,type:'up'});};
                        const captureProbe=document.createElement('div');captureProbe.style.cssText='position:fixed;left:5px;top:5px;width:40px;height:20px;z-index:99999';document.body.appendChild(captureProbe);let capturedUp=false,clickX=0;
                        captureProbe.addEventListener('pointerdown',e=>{e.stopPropagation();captureProbe.setPointerCapture(e.pointerId)});captureProbe.addEventListener('pointerup',e=>{e.stopPropagation();capturedUp=true});captureProbe.addEventListener('click',e=>{e.stopPropagation();clickX=e.clientX});
                        for(const [type,x,y] of [['down',10,10],['move',200,80],['up',200,80]])window.__SAAMAN_SDK_INPUT__({type,x:x*devicePixelRatio,y:y*devicePixelRatio,screenX:x,screenY:y,button:0});
                        captureProbe.remove();if(!capturedUp||clickX!==200)throw Error('SDK drag lost pointer capture or click coordinates');result.sdkPointerCapture=true;
                        sdkClick(find('[data-action=configuration]'));await floatingReady('dialog','[data-dialog=configuration]');
                        const runway=find('[data-input=arrival-runway]'),departure=find('[data-input=departure-runway]');
                        const chooseRunway=async(control,value)=>{
                            sdkClick(control);await wait(120);const doc=control.ownerDocument,menu=doc.querySelector('.saaman-sdk-select'),choice=menu?.querySelector('[data-value="'+value+'"]');
                            if(!choice||menu.getAttribute('role')!=='listbox')throw Error('AMAN runway choices did not open');
                            const r=menu.getBoundingClientRect(),win=doc.defaultView;if(r.left<0||r.top<0||r.right>win.innerWidth+1||r.bottom>win.innerHeight+1)throw Error('Runway choices escaped the captured pane');
                            if((await rpc('host:test-sdk-editor'))?.kind==='select')throw Error('Runway list still delegated to EuroScope');
                            sdkClick(choice);await wait(120);if(control.value!==value||doc.querySelector('.saaman-sdk-select'))throw Error('AMAN dropdown selection did not update and close');
                        };
                        for(const [control,value] of [[runway,'ESSA/19R'],[departure,'ESSA/19L'],[runway,'ESSA/01R'],[runway,'ESSA/19R'],[departure,'ESSA/01L']])await chooseRunway(control,value);
                        sdkClick(runway);await wait(80);sdkClick(runway);await wait(80);if(runway.ownerDocument.querySelector('.saaman-sdk-select'))throw Error('Runway dropdown did not toggle closed');
                        sdkClick(runway);await wait(80);sdkClick(find('[data-input=apply-time-slider]'));await wait(80);if(runway.ownerDocument.querySelector('.saaman-sdk-select'))throw Error('Outside click did not dismiss runway list');
                        for(const factor of [0.8,1.25,1]){await rpc('host:test-zoom',{factor});await wait(200);await chooseRunway(runway,'ESSA/19R');}
                        sdkClick(runway);await wait(100);await rpc('host:test-floating',{key:'dialog',capture:true});sdkClick(runway);await wait(80);
                        const gripRect=find('.frame-resize').getBoundingClientRect();result.resizeGrip=gripRect.width>=22&&gripRect.height>=22&&getComputedStyle(find('.frame-resize')).cursor==='nwse-resize';
                        if(!result.resizeGrip)throw Error('Resize grip is too small or lacks diagonal cursor');
                        const grip=find('.frame-resize'),frameBeforeCorner=await rpc('host:test-frame'),gx=gripRect.left+2,gy=gripRect.top+2;
                        if(document.elementFromPoint(gx,gy)!==grip)throw Error('Expanded resize hit area is obstructed');
                        for(const [type,delta] of [['down',0],['move',16],['up',16]])window.__SAAMAN_SDK_INPUT__({type,x:(gx+delta)*devicePixelRatio,y:(gy+delta)*devicePixelRatio,screenX:400+delta,screenY:400+delta,button:0});
                        await wait(180);const frameAfterCorner=await rpc('host:test-frame');result.resizeOuterDrag=frameAfterCorner.width===frameBeforeCorner.width+16&&frameAfterCorner.height===frameBeforeCorner.height+16;
                        if(!result.resizeOuterDrag)throw Error('Outer resize hit area did not resize pane');
                        await rpc('host:test-frame',{width:frameBeforeCorner.width,height:frameBeforeCorner.height});await wait(100);
                        result.sdkDropdownReopen=true;result.sdkDropdownZoom=true;result.sdkDropdownDismiss=true;
                        const slider=find('[data-input=apply-time-slider]');sdkClick(slider);await wait(100);if(Number(slider.value)<25||Number(slider.value)>35)throw Error('SDK range input did not update');
                        sdkClick(find('.dialog-title button'));await wait(120);if(find('[data-dialog=configuration]'))throw Error('SDK submenu close did not work');
                        result.sdkButtons=true;result.sdkDropdown=true;result.sdkRange=true;
                    }

                    // Opening/editing settings must not navigate the controller's timeline.
                    const viewportState=()=>({view:find('.view-buttons button.active')?.textContent.trim(),left:find('.horizontal-scroll').scrollLeft,slider:find('[aria-label="Scroll between timeline columns"]').value,time:find('.time-overview').getAttribute('aria-valuenow')});
                    const sameViewport=before=>{const after=viewportState();if(after.view!==before.view||Math.abs(after.left-before.left)>1||after.slider!==before.slider||after.time!==before.time)throw Error('Configuration changed timeline position: '+JSON.stringify({before,after}))};
                    const originalFrame=await rpc('host:test-frame');await rpc('host:test-frame',{width:340});await wait(180);
                    for(const label of ['Runway','FLOW',controllerData.source==='ESSA_W_APP'?'ARR-W':'ACC']){
                        const button=findAll('.view-buttons button').find(b=>b.textContent.trim()===label);if(!button)continue;button.click();await wait(140);
                        const horizontal=find('[aria-label="Scroll between timeline columns"]');horizontal.value=String(Math.min(57,Number(horizontal.max)));horizontal.dispatchEvent(new Event('input',{bubbles:true}));
                        find('.time-overview').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowUp',bubbles:true}));await wait(120);const before=viewportState();
                        if(before.left<1||Number(before.time)<1)throw Error('Viewport preservation fixture did not scroll');
                        for(const action of ['configuration','rates','configuration','rates']){
                            find('[data-action='+action+']').click();await floatingReady('dialog','[data-dialog='+action+']');sameViewport(before);
                            if(action==='configuration'){const input=find('[data-input=arrival-runway]');input.value=input.value==='ESSA/19R'?'ESSA/01R':'ESSA/19R';input.dispatchEvent(new Event('change',{bubbles:true}));await wait(100);sameViewport(before);}
                            find('.dialog-title button').click();await wait(100);sameViewport(before);
                        }
                    }
                    result.configurationPreservesViewport=true;result.ratePreservesViewport=true;
                    find('.time-overview').dispatchEvent(new KeyboardEvent('keydown',{key:'Home',bubbles:true}));findAll('.view-buttons button').find(b=>b.textContent.trim()==='Runway').click();await rpc('host:test-frame',{width:originalFrame.width});await wait(100);

                    // Individual runway choices must reveal an otherwise inactive lane.
                    const priorRunwayPlan=await rpc('plan:get'),priorRunway=priorRunwayPlan.snapshot.flights.find(f=>f.callsign==='SAAMAN_TEST').runway;
                    const inactiveRunway=['01L','01R','08','19L','19R','26'].find(r=>!priorRunwayPlan.config.active.includes('ESSA/'+r)&&priorRunwayPlan.config.departureRunway!=='ESSA/'+r);
                    const pickIndividualRunway=async runway=>{
                        const label=find('.flight[data-callsign=SAAMAN_TEST]'),bounds=label.getBoundingClientRect();
                        label.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,button:2,clientX:bounds.left+5,clientY:bounds.top+5}));await wait(40);
                        find('[data-menu=runway]').click();await floatingReady('dialog','[data-dialog=runway]');
                        const choices=findAll('[data-dialog=runway] button').filter(b=>/^(01[LR]|19[LR]|08|26)$/.test(b.textContent.trim()));
                        if(choices.length!==6)throw Error('Individual runway choices exclude inactive runways');
                        choices.find(b=>b.textContent.trim()===runway).click();await wait(300);
                    };
                    await pickIndividualRunway(inactiveRunway);
                    const inactivePlan=await rpc('plan:get'),inactiveFlight=inactivePlan.snapshot.flights.find(f=>f.callsign==='SAAMAN_TEST'),inactiveLabel=find('.flight[data-callsign=SAAMAN_TEST]');
                    if(inactiveFlight.runway!==inactiveRunway||inactiveFlight.issue||!inactiveFlight.secondaryRunwayAccepted||!inactiveLabel?.closest('.timeline-column')||JSON.stringify(inactivePlan.config)!==JSON.stringify(priorRunwayPlan.config))throw Error('Individual inactive runway is missing from the timeline or altered the shared plan');
                    result.inactiveRunwayLane=true;result.individualRunwayChoices=6;
                    await pickIndividualRunway(priorRunway);
                    if((await rpc('plan:get')).snapshot.flights.find(f=>f.callsign==='SAAMAN_TEST').runway!==priorRunway)throw Error('Individual runway cannot be restored');
                    const recoveryLabel=find('.flight[data-callsign=SAAMAN_TEST]'),recoveryBounds=recoveryLabel.getBoundingClientRect();
                    recoveryLabel.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,button:2,clientX:recoveryBounds.left+5,clientY:recoveryBounds.top+5}));await wait(50);
                    find('[data-menu=missed]').click();await wait(300);
                    find('[data-action=missed]').click();await floatingReady('dialog','[data-dialog=missed]');
                    if(findAll('[data-dialog=missed] input[type=checkbox]').length)throw Error('Missed approach must use aircraft buttons, not checkboxes');
                    find('[data-action=recovery-aircraft][data-callsign=SAAMAN_TEST]').click();await floatingReady('dialog','[data-dialog=reinsert-on]');
                    const iafs=findAll('[data-action=reinsert-on-iaf]');if(iafs.length!==4)throw Error('Recovery IAF choices are missing');
                    const selectedIaf=iafs.find(b=>!b.disabled);if(!selectedIaf)throw Error('No supported recovery IAF');const fix=selectedIaf.dataset.iaf;selectedIaf.click();
                    let restored;for(let attempt=0;attempt<30;attempt++){await wait(100);restored=await rpc('plan:get');if(restored.edits?.SAAMAN_TEST?.recoveryEntry?.fix===fix&&restored.snapshot.flights.find(f=>f.callsign==='SAAMAN_TEST').mode==='sequenced')break;}
                    if(restored.edits?.SAAMAN_TEST?.recoveryEntry?.fix!==fix||restored.snapshot.flights.find(f=>f.callsign==='SAAMAN_TEST').mode!=='sequenced')throw Error('Selecting IAF did not immediately reinsert the aircraft');
                    if(find('[data-dialog=reinsert-on]'))throw Error('Recovery selection required another confirmation');
                    result.missedReinsertNoCheckbox=true;result.missedReinsertImmediate=true;result.recoveryIaf=fix;
                    result.ok=true;
                }catch(error){result.error=String(error.message||error)}
                window.chrome.webview.postMessage({id:999999,method:'host:test-operations',data:result});
            })();true;)JS",nullptr);
            browser->ExecuteScript(L"document.body.innerText",Callback<ICoreWebView2ExecuteScriptCompletedHandler>([weak](HRESULT code,LPCWSTR value)->HRESULT{
                auto self=weak.lock();if(!self)return S_OK;std::ofstream output(self->host.context->directory/L"host-ui.txt");output<<Narrow(value);
                ComPtr<IStream> stream;const auto image=self->host.context->directory/L"SAAMAN-native-preview.png";
                if(SUCCEEDED(SHCreateStreamOnFileEx(image.c_str(),STGM_CREATE|STGM_WRITE,FILE_ATTRIBUTE_NORMAL,TRUE,nullptr,&stream))){
                    self->browser->CapturePreview(COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG,stream.Get(),Callback<ICoreWebView2CapturePreviewCompletedHandler>([weak,stream](HRESULT result)->HRESULT{
                        auto window=weak.lock();if(window){std::ofstream(window->host.context->directory/L"host-capture-status.txt")<<result;SetEvent(window->host.testDone);}return S_OK;
                    }).Get());
                }else SetEvent(self->host.testDone);return code;
            }).Get());
        }
        LRESULT Message(UINT message,WPARAM w,LPARAM l){
            // The opaque WebView paints the content. Do not erase it to a
            // class brush between successive software-composited drag frames.
            if(!auth&&message==WM_ERASEBKGND)return 1;
            if(!auth&&message==WM_PAINT){Paint();return 0;}
            if(!auth&&message==WM_PRINTCLIENT&&w){RECT client{};GetClientRect(hwnd,&client);DrawPanelChrome(reinterpret_cast<HDC>(w),client,supervisor);return 0;}
            if(!auth&&message==WM_LBUTTONDOWN){
                RECT client;GetClientRect(hwnd,&client);const int x=static_cast<short>(LOWORD(l)),y=static_cast<short>(HIWORD(l));
                if(y<18&&x>client.right-18){SendMessageW(hwnd,WM_CLOSE,0,0);return 0;}
                if(y<18||x>=client.right-7||y>=client.bottom-7){dragging=y<18;resizing=!dragging;GetCursorPos(&dragStart);GetWindowRect(hwnd,&dragRect);MapWindowPoints(HWND_DESKTOP,GetParent(hwnd),reinterpret_cast<POINT*>(&dragRect),2);SetCapture(hwnd);return 0;}
            }
            if(!auth&&message==WM_MOUSEMOVE&&(dragging||resizing)){
                POINT current{};if(GetCursorPos(&current))MoveFrame(current);return 0;
            }
            if(message==WM_LBUTTONUP||message==WM_CAPTURECHANGED){dragging=false;resizing=false;if(message==WM_LBUTTONUP&&GetCapture()==hwnd)ReleaseCapture();}
            if(!auth&&message==WM_SETCURSOR){POINT point;GetCursorPos(&point);ScreenToClient(hwnd,&point);RECT client;GetClientRect(hwnd,&client);if(point.x>=client.right-7||point.y>=client.bottom-7){SetCursor(LoadCursorW(nullptr,IDC_SIZENWSE));return TRUE;}}
            if(!auth&&message==WM_WINDOWPOSCHANGING){
                auto* position=reinterpret_cast<WINDOWPOS*>(l);
                if(position&&(!(position->flags&SWP_NOMOVE)||!(position->flags&SWP_NOSIZE))){
                    // Keep the no-copy drag fix, but allow normal repainting
                    // when a newly opened submenu receives its content size.
                    // Deferring resize paint can leave the software WebView's
                    // old surface visible after its viewport has changed.
                    const bool knownBounds=GetWindowRect(hwnd,&previousBounds)!=FALSE;
                    const bool sizeChanged=!(position->flags&SWP_NOSIZE)&&(!knownBounds||position->cx!=previousBounds.right-previousBounds.left||position->cy!=previousBounds.bottom-previousBounds.top);
                    position->flags|=SWP_NOCOPYBITS;
                    if(!sizeChanged)position->flags|=SWP_NOREDRAW;
                    if(knownBounds){MapWindowPoints(HWND_DESKTOP,GetParent(hwnd),reinterpret_cast<POINT*>(&previousBounds),2);havePreviousBounds=true;}
                }
            }
            if(message==WM_WINDOWPOSCHANGED){
                SyncSurface();
                if(controller)controller->NotifyParentWindowPositionChanged();
                if(!auth&&havePreviousBounds){
                    const HWND parent=GetParent(hwnd);RECT current{},damage{};GetWindowRect(hwnd,&current);MapWindowPoints(HWND_DESKTOP,parent,reinterpret_cast<POINT*>(&current),2);UnionRect(&damage,&previousBounds,&current);
                    // Moving a pane does not invalidate the sector-map cache.
                    // Let EuroScope service a normal SDK refresh, without a
                    // parent erase/forced WM_PAINT during the move callback.
                    RedrawWindow(parent,&damage,nullptr,RDW_INVALIDATE|RDW_NOERASE|RDW_NOCHILDREN);
                    RedrawWindow(hwnd,nullptr,nullptr,RDW_INVALIDATE|RDW_NOERASE|RDW_ALLCHILDREN);
                    host.MarkRadarDirty();havePreviousBounds=false;
                }
            }
            if(message==WM_SIZE){
                Bounds();
                // Invalidate the browser descendants after applying the new
                // viewport, rather than only painting the host's frame.
                RedrawWindow(hwnd,nullptr,nullptr,RDW_INVALIDATE|RDW_NOERASE|RDW_ALLCHILDREN);
                return 0;
            }
            if(message==WM_SETFOCUS&&controller){controller->MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC);return 0;}
            if(message==WM_CLOSE&&floating&&!host.stopping){Present(false);if(auto owner=floatingOwner.lock())if(owner->browser){const auto event=Wide(Json({{"event","floating-close"},{"key",floatingKey}}).dump());owner->browser->PostWebMessageAsJson(event.c_str());}return 0;}
            if(message==WM_CLOSE&&!auth&&!host.stopping){host.visible[supervisor?1:0].store(false);Present(false);return 0;}
            if(message==WM_CLOSE||message==CloseAuth){DestroyWindow(hwnd);return 0;}
            if(message==WM_DESTROY){destroying=true;{std::lock_guard lock(host.surfaceMutex);host.surfaces.erase(surfaceId);}if(!auth&&!floating){host.visible[supervisor?1:0].store(false);host.panels[supervisor?1:0].store(nullptr);}if(openDeferral){openDeferral->Complete();openDeferral.Reset();openArgs.Reset();}if(auth&&!completed)if(auto owner=authOwner.lock())owner->Reply(authRequest,Json(),false,401,"Sign-in cancelled");if(controller)controller->Close();browser.Reset();controller.Reset();environment.Reset();return 0;}
            if(message==WM_NCDESTROY){const auto closing=hwnd;SetWindowLongPtrW(closing,GWLP_USERDATA,0);hwnd=nullptr;return DefWindowProcW(closing,message,w,l);}
            return DefWindowProcW(hwnd,message,w,l);
        }
    };
    HINSTANCE module;HMODULE retained=nullptr;std::shared_ptr<Context> context;HANDLE thread=nullptr,ready=nullptr,testDone=nullptr;DWORD threadId=0;double uiZoom=1.0;bool zoomInitialized=false,stopping=false;std::vector<std::shared_ptr<Window>> windows;
    std::unique_ptr<CoordinationPopup> coordination;
    std::unique_ptr<PrivateEdit> privateEditor;
    unsigned surfaceSerial=0;unsigned long long surfaceOrder=0;std::mutex surfaceMutex;std::map<unsigned,RadarSurface> surfaces;Json editor;
    std::string inputCursor;
    void SyncCoordination(){
        if(!context->sdkSurfaces||!coordination)return;auto surface=coordination->Surface(parent);{std::lock_guard lock(surfaceMutex);surfaces[surface.id]=std::move(surface);}MarkRadarDirty();
    }
    HWND parent=nullptr,testParent=nullptr;RECT reportedRadar{},radar{},visibleRadar{};Attachment requestedAttachment{};std::mutex binding;std::atomic<bool> visible[2]{};std::atomic<HWND> panels[2]{};std::atomic<bool> radarDirty{false};std::atomic<HWND> redrawTarget{nullptr};std::atomic<UINT> redrawMessage{0};
    HWND uiObserver=nullptr;bool hostUiBusy=false;
    void ClearAircraftHover(){
        bool changed=false;{std::lock_guard lock(context->mutex);changed=!context->aircraftHover.callsign.empty();context->aircraftHover.Clear();}
        if(changed)MarkRadarDirty();
    }
    void RefreshHostUi(){
        bool expired=false;{std::lock_guard lock(context->mutex);if(!context->aircraftHover.callsign.empty()&&context->aircraftHover.Active(AircraftLinkTick()).empty()){context->aircraftHover.Clear();expired=true;}}
        if(expired)MarkRadarDirty();
        if(!IsWindow(parent))return;
        if(context->sdkSurfaces){for(const auto& window:windows)if(!window->destroying)window->CaptureSurface();return;}
        const bool busy=HostMenuActive(parent);
        if(busy!=hostUiBusy){
            hostUiBusy=busy;
            for(const auto& window:windows)if(!window->auth&&!window->destroying&&window->hwnd)window->Present(window->floating?window->floatingVisible:visible[window->supervisor?1:0].load());
            if(coordination)coordination->AllowHostUi(!busy);
            MarkRadarDirty();
        }
        bool changed=false;
        for(const auto& window:windows)if(!window->auth&&!window->destroying&&window->hwnd)changed=window->hostOcclusion.Apply(window->hwnd,parent,context->test)||changed;
        if(changed){RedrawWindow(parent,nullptr,nullptr,RDW_INVALIDATE|RDW_ALLCHILDREN);MarkRadarDirty();}
    }
    static LRESULT CALLBACK UiObserver(HWND hwnd,UINT message,WPARAM w,LPARAM l){
        if(message==WM_NCCREATE)SetWindowLongPtrW(hwnd,GWLP_USERDATA,reinterpret_cast<LONG_PTR>(reinterpret_cast<CREATESTRUCTW*>(l)->lpCreateParams));
        auto* self=reinterpret_cast<Impl*>(GetWindowLongPtrW(hwnd,GWLP_USERDATA));
        if(self&&(message==WM_TIMER||message==WM_APP+1)){try{self->RefreshHostUi();}catch(...){/* Do not unwind into the host message pump. */}return 0;}
        return DefWindowProcW(hwnd,message,w,l);
    }
    void ShareZoom(double zoom){
        if(!std::isfinite(zoom)||zoom<0.25||zoom>5)return;
        uiZoom=zoom;zoomInitialized=true;if(coordination){coordination->SetZoom(zoom);SyncCoordination();}for(const auto& window:windows)if(!window->destroying)window->ApplyZoom(zoom);
    }
    void MarkRadarDirty(){const bool pending=radarDirty.exchange(true);const auto target=redrawTarget.load();if(target&&!pending)PostMessageW(target,redrawMessage.load(),0,0);}
    void EnsureBackground(){
        if(!IsWindow(parent)||stopping)return;
        for(const auto& window:windows)if(!window->auth&&!window->supervisor&&!window->floating&&!window->destroying)return;
        // One hidden main renderer owns the connection and calculation worker.
        // Its identity watcher joins when EuroScope logs in; Show reuses it.
        auto window=std::make_shared<Window>(*this,false);windows.push_back(window);window->Create(false);
    }
    Impl(HINSTANCE image,std::shared_ptr<Context> data):module(image),context(std::move(data)){
        ready=CreateEventW(nullptr,TRUE,FALSE,nullptr);testDone=CreateEventW(nullptr,TRUE,FALSE,nullptr);
        GetModuleHandleExW(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS,reinterpret_cast<LPCWSTR>(&ThreadProc),&retained);
        thread=CreateThread(nullptr,0,ThreadProc,this,0,&threadId);if(!thread)throw std::runtime_error("Cannot start SAAMAN window thread");WaitForSingleObject(ready,10000);
    }
    ~Impl(){if(thread){PostThreadMessageW(threadId,StopMessage,0,0);WaitForSingleObject(thread,INFINITE);CloseHandle(thread);}CloseHandle(ready);CloseHandle(testDone);}
    static LRESULT CALLBACK Procedure(HWND hwnd,UINT msg,WPARAM w,LPARAM l){
        Window* window=reinterpret_cast<Window*>(GetWindowLongPtrW(hwnd,GWLP_USERDATA));
        if(msg==WM_NCCREATE){window=static_cast<Window*>(reinterpret_cast<CREATESTRUCTW*>(l)->lpCreateParams);window->hwnd=hwnd;SetWindowLongPtrW(hwnd,GWLP_USERDATA,reinterpret_cast<LONG_PTR>(window));}
        if(!window)return DefWindowProcW(hwnd,msg,w,l);return window->Message(msg,w,l);
    }
    static DWORD WINAPI ThreadProc(void* parameter){
        auto& self=*static_cast<Impl*>(parameter);const HMODULE retained=self.retained;
        CoInitializeEx(nullptr,COINIT_APARTMENTTHREADED);
        WNDCLASSW type{};type.hInstance=self.module;type.lpfnWndProc=Procedure;type.lpszClassName=WindowClass;type.hCursor=LoadCursorW(nullptr,IDC_ARROW);type.hbrBackground=static_cast<HBRUSH>(GetStockObject(DKGRAY_BRUSH));RegisterClassW(&type);
        if(self.context->test){WNDCLASSW mock{};mock.hInstance=self.module;mock.lpfnWndProc=DefWindowProcW;mock.lpszClassName=L"SAAMANTestRadar";RegisterClassW(&mock);self.parent=self.testParent=CreateWindowExW(0,mock.lpszClassName,L"Test radar",WS_OVERLAPPEDWINDOW,0,0,1200,1000,nullptr,nullptr,self.module,nullptr);GetClientRect(self.parent,&self.reportedRadar);self.radar=self.visibleRadar=self.reportedRadar;}

        WNDCLASSW observer{};observer.hInstance=self.module;observer.lpfnWndProc=UiObserver;observer.lpszClassName=L"SAAMANHostUiObserver";RegisterClassW(&observer);
        self.uiObserver=CreateWindowExW(0,observer.lpszClassName,L"SAAMAN host UI observer",0,0,0,0,0,HWND_MESSAGE,nullptr,self.module,&self);SetTimer(self.uiObserver,1,self.context->sdkSurfaces?16:100,nullptr);
        MSG msg{};PeekMessageW(&msg,nullptr,WM_USER,WM_USER,PM_NOREMOVE);SetEvent(self.ready);
        while(GetMessageW(&msg,nullptr,0,0)>0){
            if(!msg.hwnd&&msg.message==AttachMessage){
                std::unique_ptr<Attachment> data(reinterpret_cast<Attachment*>(msg.lParam));
                if(!IsWindow(data->parent))continue;
                self.parent=data->parent;self.reportedRadar=data->reportedRadar;self.radar=data->radar;self.visibleRadar=data->visibleRadar;
                for(const auto& window:self.windows)if(!window->auth&&window->hwnd){
                    if(GetParent(window->hwnd)!=self.parent){window->hostOcclusion.Bind(self.parent);SetParent(window->hwnd,self.parent);}
                    window->FitRadar();
                }
                self.EnsureBackground();
            }
            else if(!msg.hwnd&&(msg.message==ShowMessage||msg.message==ToggleMessage||msg.message==ResetLayoutMessage)){
                if(!IsWindow(self.parent))continue;
                self.radar=ClientRadarBounds(self.parent,self.reportedRadar);
                self.visibleRadar=VisibleRadarBounds(self.parent,self.radar,self.context->test);
                const bool supervisor=msg.wParam!=0;std::shared_ptr<Window> existing;
                for(const auto& window:self.windows)if(!window->auth&&!window->floating&&window->supervisor==supervisor&&!window->destroying){existing=window;break;}
                if(existing){
                    if(msg.message==ResetLayoutMessage)existing->FitRadar(true);
                    const bool show=msg.message!=ToggleMessage||!self.visible[supervisor?1:0].load();
                    self.visible[supervisor?1:0].store(show);
                    if(show&&existing->supervisor&&existing->browser)existing->browser->Reload();
                    existing->Present(show);
                }
                else{auto window=std::make_shared<Window>(self,supervisor);self.windows.push_back(window);window->Create();}
            }else if(!msg.hwnd&&msg.message==InputMessage){std::unique_ptr<Json> input(reinterpret_cast<Json*>(msg.lParam));if(input->value("window",0u)==0xFFFFFFFFu&&self.coordination){if(input->value("button",0)==0)self.coordination->Pointer(self.parent,{input->at("x").get<int>(),input->at("y").get<int>()},input->value("type",std::string()));self.SyncCoordination();}else for(const auto& window:self.windows)if(window->surfaceId==input->value("window",0u)){window->DispatchInput(*input);break;}}
            else if(!msg.hwnd&&msg.message==EditMessage){std::unique_ptr<Json> input(reinterpret_cast<Json*>(msg.lParam));for(const auto& window:self.windows)if(window->surfaceId==input->value("window",0u)&&window->browser&&!window->destroying){window->browser->ExecuteScript(Wide("window.__SAAMAN_SDK_EDIT__?.("+input->dump()+")").c_str(),nullptr);window->surfaceDirty=true;break;}}
            else if(!msg.hwnd&&msg.message==PulseMessage){self.EnsureBackground();for(const auto& window:self.windows)if(!window->auth&&window->browser)window->browser->PostWebMessageAsJson(L"{\"event\":\"pulse\"}");}
            else if(!msg.hwnd&&msg.message==AircraftSelectionMessage){
                Json selection;{std::lock_guard lock(self.context->mutex);selection={{"event","aircraft-selection"},{"callsign",self.context->aircraftSelection.Active(AircraftLinkTick())}};}
                const auto event=Wide(selection.dump());for(const auto& window:self.windows)if(!window->auth&&window->browser&&!window->destroying)window->browser->PostWebMessageAsJson(event.c_str());
            }
            else if(!msg.hwnd&&msg.message==AircraftHoverResetMessage){for(const auto& window:self.windows)if(!window->auth&&!window->supervisor&&!window->floating&&window->browser&&!window->destroying)window->browser->PostWebMessageAsJson(L"{\"event\":\"aircraft-hover-reset\"}");}
            else if(!msg.hwnd&&msg.message==HideMessage){for(const auto& window:self.windows)if(!window->auth&&window->hwnd){self.visible[window->supervisor?1:0].store(false);window->Present(false);}}
            else if(!msg.hwnd&&msg.message==StopMessage){self.stopping=true;self.ClearAircraftHover();self.privateEditor.reset();self.coordination.reset();for(const auto& window:self.windows)if(window->hwnd)DestroyWindow(window->hwnd);self.windows.clear();break;}
            else{if(self.privateEditor&&self.privateEditor->Route(msg))continue;if(self.coordination&&self.coordination->Route(msg))continue;TranslateMessage(&msg);DispatchMessageW(&msg);}
        }
        if(self.uiObserver){KillTimer(self.uiObserver,1);DestroyWindow(self.uiObserver);self.uiObserver=nullptr;}UnregisterClassW(L"SAAMANHostUiObserver",self.module);
        if(self.testParent){DestroyWindow(self.testParent);UnregisterClassW(L"SAAMANTestRadar",self.module);}UnregisterClassW(WindowClass,self.module);CoUninitialize();FreeLibraryAndExitThread(retained,0);
    }
};
Host::Host(HINSTANCE module,std::shared_ptr<Context> context):impl(std::make_unique<Impl>(module,std::move(context))){}
Host::~Host()=default;
void Host::Show(bool supervisor){PostThreadMessageW(impl->threadId,ShowMessage,supervisor?1:0,0);}
void Host::ResetLayout(){PostThreadMessageW(impl->threadId,ResetLayoutMessage,0,0);}
void Host::Hide(){PostThreadMessageW(impl->threadId,HideMessage,0,0);}
void Host::Pulse(){PostThreadMessageW(impl->threadId,PulseMessage,0,0);}
void Host::Attach(HWND parent,RECT radar){
    if(!IsWindow(parent)||IsRectEmpty(&radar))return;
    const auto clientRadar=ClientRadarBounds(parent,radar);
    const Attachment next{parent,radar,clientRadar,VisibleRadarBounds(parent,clientRadar,impl->context->test),GetSystemMetrics(SM_CMONITORS)};
    std::lock_guard lock(impl->binding);
    const auto& prior=impl->requestedAttachment;
    if(prior.parent==parent&&prior.monitorCount==next.monitorCount&&EqualRect(&prior.reportedRadar,&next.reportedRadar)&&EqualRect(&prior.radar,&next.radar)&&EqualRect(&prior.visibleRadar,&next.visibleRadar))return;
    auto data=std::make_unique<Attachment>(next);
    if(PostThreadMessageW(impl->threadId,AttachMessage,0,reinterpret_cast<LPARAM>(data.get()))){
        data.release();impl->requestedAttachment=next;
    }
}
void Host::Toggle(bool supervisor){PostThreadMessageW(impl->threadId,ToggleMessage,supervisor?1:0,0);}
bool Host::IsVisible(bool supervisor)const{return impl->visible[supervisor?1:0].load();}
HWND Host::PanelHandle(bool supervisor)const{return impl->panels[supervisor?1:0].load();}
void Host::RefreshHostUi(){if(impl->uiObserver)SendMessageW(impl->uiObserver,WM_APP+1,0,0);}
void Host::SetRadarRefreshTarget(HWND target,UINT message){impl->redrawMessage.store(message);impl->redrawTarget.store(target);}
bool Host::ConsumeRadarRefresh(){return impl->radarDirty.exchange(false);}
void Host::DrawChrome(HDC)const{
    // Chrome is in the child browser surface. A radar refresh must neither
    // write pane pixels to the SDK cache nor invalidate every browser child.
}
std::vector<Host::Pane> Host::PaintRadar(HDC dc)const{
    std::vector<Pane> result;if(!impl->context->sdkSurfaces)return result;
    std::lock_guard lock(impl->surfaceMutex);std::vector<const RadarSurface*> ordered;for(const auto& [id,surface]:impl->surfaces)if(surface.visible)ordered.push_back(&surface);
    std::sort(ordered.begin(),ordered.end(),[](const auto* a,const auto* b){if(a==b)return false;if(a->id==0xFFFFFFFFu)return false;if(b->id==0xFFFFFFFFu)return true;return a->order<b->order;});
    for(const auto* surface:ordered){PaintRadarSurface(dc,*surface);result.push_back({surface->id,surface->bounds});}return result;
}
void Host::Pointer(unsigned id,POINT point,POINT screen,const char* type,int button,int delta,unsigned modifiers){
    if(type&&std::strcmp(type,"leave")==0)impl->ClearAircraftHover();
    auto input=std::make_unique<Json>(Json{{"window",id},{"type",type},{"x",point.x},{"y",point.y},{"screenX",screen.x},{"screenY",screen.y},{"button",button},{"delta",delta},{"ctrl",(modifiers&1)!=0},{"shift",(modifiers&2)!=0},{"alt",(modifiers&4)!=0}});
    if(PostThreadMessageW(impl->threadId,InputMessage,0,reinterpret_cast<LPARAM>(input.get())))input.release();
}
void Host::SetAircraftSelection(const std::string& callsign,bool connected,bool selectedAgain){
    const auto call=connected&&AircraftLinkCallsign(callsign)?callsign:std::string();bool changed=false,cleared=false;
    {std::lock_guard lock(impl->context->mutex);changed=impl->context->aircraftSelection.Observe(call,AircraftLinkTick(),selectedAgain);impl->context->aircraftLinkConnected=connected;if(!connected){cleared=!impl->context->aircraftHover.callsign.empty();impl->context->aircraftHover.Clear();}}
    if(changed)PostThreadMessageW(impl->threadId,AircraftSelectionMessage,0,0);
    if(cleared){impl->MarkRadarDirty();PostThreadMessageW(impl->threadId,AircraftHoverResetMessage,0,0);}
}
std::string Host::HoveredAircraft()const{
    if(!impl->visible[0].load())return {};
    std::lock_guard lock(impl->context->mutex);return impl->context->aircraftLinkConnected?impl->context->aircraftHover.Active(AircraftLinkTick()):std::string();
}
Json Host::TakeEditor(){std::lock_guard lock(impl->surfaceMutex);auto result=std::move(impl->editor);impl->editor=nullptr;return result;}
void Host::FinishEditor(const Json& editor,const std::string& value){auto input=std::make_unique<Json>(editor);(*input)["value"]=value;if(PostThreadMessageW(impl->threadId,EditMessage,0,reinterpret_cast<LPARAM>(input.get())))input.release();}
HCURSOR Host::InputCursor(unsigned id,POINT point)const{
    std::lock_guard lock(impl->surfaceMutex);
    // Resolve the corner on the radar thread, before the asynchronous browser reply.
    const auto pane=impl->surfaces.find(id);
    if(pane!=impl->surfaces.end()){const auto& s=pane->second;const RECT grip{s.bounds.right-s.resizeGrip,s.bounds.bottom-s.resizeGrip,s.bounds.right,s.bounds.bottom};if(s.visible&&s.resizeGrip&&PtInRect(&grip,point))return LoadCursorW(nullptr,IDC_SIZENWSE);}
    const auto& cursor=impl->inputCursor;
    if(pane!=impl->surfaces.end()&&pane->second.resizeGrip&&cursor=="nwse-resize")return LoadCursorW(nullptr,IDC_ARROW);
    return LoadCursorW(nullptr,cursor=="pointer"?IDC_HAND:cursor=="text"?IDC_IBEAM:cursor=="move"?IDC_SIZEALL:cursor=="nwse-resize"?IDC_SIZENWSE:cursor=="ns-resize"?IDC_SIZENS:cursor=="ew-resize"?IDC_SIZEWE:IDC_ARROW);
}

}
