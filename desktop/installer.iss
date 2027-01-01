; ContentStudio Windows Standalone Installer (Inno Setup 6/7)
; - Zero-UAC per-user install into {localappdata}\Programs\ContentStudio
; - Bundles Node.js + Embedded Python 3.14.11 (with qianzhi-harness SDK) + opencli + ContentStudio app
; - User data lives safely in {localappdata}\ContentStudio\data -> seamless in-place upgrades!

#ifndef AppVersion
  #define AppVersion "0.4.46"
#endif
#ifndef StageDir
  #define StageDir "stage\ContentStudio"
#endif
#ifndef OutputDir
  #define OutputDir "dist"
#endif
#ifndef AppIcon
  #define AppIcon "assets\icon.ico"
#endif

[Setup]
AppId={{8D7B2F59-9C41-4A1E-B6D8-42A1C9E05173}
AppName=ContentStudio
AppVersion={#AppVersion}
AppVerName=ContentStudio {#AppVersion}
AppPublisher=千智启源 · ContentStudio
AppPublisherURL=https://qianzhi.top
DefaultDirName={localappdata}\Programs\ContentStudio
DefaultGroupName=ContentStudio
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=dialog
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputDir={#OutputDir}
OutputBaseFilename=ContentStudio-Setup-{#AppVersion}
SetupIconFile={#AppIcon}
UninstallDisplayIcon={app}\ContentStudio.exe
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
CloseApplications=force
RestartApplications=no

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "Create a Desktop shortcut (创建桌面快捷方式)"; GroupDescription: "Shortcuts:"

[Files]
Source: "{#StageDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\ContentStudio"; Filename: "{app}\ContentStudio.exe"; IconFilename: "{app}\assets\icon.ico"
Name: "{group}\Uninstall ContentStudio"; Filename: "{uninstallexe}"
Name: "{autodesktop}\ContentStudio"; Filename: "{app}\ContentStudio.exe"; IconFilename: "{app}\assets\icon.ico"; Tasks: desktopicon

[Run]
Filename: "{app}\ContentStudio.exe"; Description: "Launch ContentStudio now (立即启动 ContentStudio)"; Flags: nowait postinstall skipifsilent

[UninstallDelete]
Type: filesandordirs; Name: "{app}\app\scripts\__pycache__"
