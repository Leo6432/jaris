; Étape 153 — ajouts de Jaris à l'installeur d'electron-builder (nsis.include, electron-builder.yml).
;
; Léo : « Échec de désinstallation des anciens fichiers d'application… : 2 ». Pendant une mise à jour, l'ancien
; désinstalleur déplace chaque fichier du dossier du programme et abandonne (code 2) au premier fichier encore
; occupé. Deux choses lancées par Jaris pouvaient survivre à sa fermeture :
;   - le conteneur SearXNG (recherche web), créé par les anciennes versions DEPUIS le dossier du programme,
;     dont il montait un sous-dossier, et relancé par Docker en permanence ;
;   - les deux programmes Python de la voix, jamais arrêtés quand Jaris quittait par app.quit().
; Jaris les arrête lui-même désormais (main.ts ; SearXNG n'existe plus depuis l'étape 337), mais c'est l'installeur de la NOUVELLE version
; qui doit débloquer la mise à jour depuis une ancienne : d'où ce nettoyage, AVANT que l'ancien désinstalleur
; ne tourne. Commandes en clair, sans droits administrateur, et rien qui ne soit à Jaris :
;   - seuls les conteneurs du service `searxng` de l'ancien projet Compose de Jaris (`resources`) et ceux du
;     projet `jaris-searxng` sont retirés ;
;   - seuls les Python qui exécutent voice_server.py ou tts_server.py sont arrêtés, et seulement si Jaris
;     lui-même ne tourne plus (ils seraient alors orphelins).
; Docker absent, arrêté ou PowerShell indisponible : les commandes échouent sans rien bloquer.

!macro customInit
  nsExec::Exec `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -Command "docker ps -aq --filter label=com.docker.compose.project=resources --filter label=com.docker.compose.service=searxng | ForEach-Object { docker rm -f $$_ }"`
  Pop $0
  ; Étape 337 : la recherche web n'utilise plus SearXNG. Son conteneur actuel (projet `jaris-searxng`) est retiré aussi ;
  ; Jaris finit le ménage au démarrage (image, dossier) si Docker était arrêté à ce moment-là.
  nsExec::Exec `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -Command "docker ps -aq --filter label=com.docker.compose.project=jaris-searxng | ForEach-Object { docker rm -f $$_ }"`
  Pop $0
  nsExec::Exec `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -Command "if (-not (Get-Process -Name Jaris -ErrorAction SilentlyContinue)) { Get-CimInstance Win32_Process | Where-Object { $$_.Name -match '^pythonw?\.exe$$' -and $$_.CommandLine -match '(voice|tts)_server\.py' } | ForEach-Object { Stop-Process -Id $$_.ProcessId -Force -ErrorAction SilentlyContinue } }"`
  Pop $0
!macroend

; Étape 154, Léo (capture de Paramètres → Applications, filtre « C: ») : Jaris y apparaissait sur C alors
; qu'il est installé sur D. electron-builder n'écrit le dossier d'installation (InstallLocation) que dans sa
; propre clé de registre, jamais dans la clé « Uninstall » que Windows lit pour ranger les applications par
; disque : sans elle, Windows les range d'office sur le disque système. Seul l'affichage était faux (les
; 355 Mo indiqués sont la taille du programme, qui est bien sur D). Écrite après registryAddInstallInfo ;
; la clé entière est supprimée à la désinstallation, rien à nettoyer.
!macro customInstall
  WriteRegStr SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}" InstallLocation "$INSTDIR"
!macroend

; Étape 621 (Léo : « quand on désinstalle, ça doit obligatoirement tout désinstaller »). Le désinstalleur d'electron-builder
; n'effaçait que le programme : conversations, modèles et moteurs restaient, des dizaines de Go. Il lance maintenant
; erase-jaris.mjs avec le Node de Jaris.exe, tant que le programme est encore là. JAMAIS pendant une mise à jour, une
; réinstallation par-dessus ou « Déplacer » : l'installeur y rappelle l'ancien désinstalleur avec `/KEEP_APP_DATA --updated`
; (uninstallOldVersion, installUtil.nsh) ; l'un OU l'autre suffit à ne rien effacer.
!ifdef BUILD_UNINSTALLER
  Var jarisParentIsRoot

  !macro customUnWelcomePage
    !define MUI_WELCOMEPAGE_TEXT "$(jarisUninstallText)"
    !insertmacro MUI_UNPAGE_WELCOME
  !macroend

  !macro customUnInstall
    ${GetParameters} $R0
    ClearErrors
    ${GetOptions} $R0 "/KEEP_APP_DATA" $R1
    ${If} ${Errors}
    ${AndIfNot} ${isUpdated}
      System::Call 'kernel32::SetEnvironmentVariable(t "ELECTRON_RUN_AS_NODE", t "1")'
      nsExec::ExecToLog '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "$INSTDIR\resources\uninstall\erase-jaris.mjs" --tout-effacer'
      Pop $R0
      ; PARENT_IS_ROOT (erase-jaris.mjs) : le programme est rangé dans le dossier de Jaris (`D:\Jaris\Jaris`).
      ${If} $R0 == 10
        StrCpy $jarisParentIsRoot "1"
      ${EndIf}
    ${EndIf}
    ClearErrors
  !macroend

  ; Une phrase par langue de l'installeur (addLangs : les 26 d'electron-builder) ; une de moins = erreur de compilation.
  ; customHeader : inséré après les langues et les bibliothèques de NSIS (installer.nsi).
  !macro customHeader
    LangString jarisUninstallText ${LANG_ENGLISH} "You are about to uninstall Jaris.$\r$\n$\r$\nEverything Jaris put on this PC will be erased: your conversations, your images, your settings and the downloaded models. This cannot be undone."
    LangString jarisUninstallText ${LANG_GERMAN} "Sie sind dabei, Jaris zu deinstallieren.$\r$\n$\r$\nAlles, was Jaris auf diesem PC abgelegt hat, wird gelöscht: Ihre Unterhaltungen, Ihre Bilder, Ihre Einstellungen und die heruntergeladenen Modelle. Das lässt sich nicht rückgängig machen."
    LangString jarisUninstallText ${LANG_FRENCH} "Vous êtes sur le point de désinstaller Jaris.$\r$\n$\r$\nTout ce que Jaris a mis sur ce PC sera effacé : vos conversations, vos images, vos réglages et les modèles téléchargés. Cette action est définitive."
    LangString jarisUninstallText ${LANG_SPANISHINTERNATIONAL} "Está a punto de desinstalar Jaris.$\r$\n$\r$\nSe borrará todo lo que Jaris ha guardado en este PC: sus conversaciones, sus imágenes, sus ajustes y los modelos descargados. Esta acción no se puede deshacer."
    LangString jarisUninstallText ${LANG_SIMPCHINESE} "即将卸载 Jaris。$\r$\n$\r$\nJaris 在这台电脑上保存的所有内容都将被删除：您的对话、图片、设置以及已下载的模型。此操作无法撤销。"
    LangString jarisUninstallText ${LANG_TRADCHINESE} "即將解除安裝 Jaris。$\r$\n$\r$\nJaris 在這台電腦上儲存的所有內容都將被刪除：您的對話、圖片、設定以及已下載的模型。此操作無法復原。"
    LangString jarisUninstallText ${LANG_JAPANESE} "Jaris をアンインストールします。$\r$\n$\r$\nJaris がこの PC に保存したものはすべて削除されます：会話、画像、設定、ダウンロードしたモデル。この操作は元に戻せません。"
    LangString jarisUninstallText ${LANG_KOREAN} "Jaris를 제거하려고 합니다.$\r$\n$\r$\nJaris가 이 PC에 저장한 모든 것이 삭제됩니다: 대화, 이미지, 설정, 다운로드한 모델. 이 작업은 되돌릴 수 없습니다."
    LangString jarisUninstallText ${LANG_ITALIAN} "Stai per disinstallare Jaris.$\r$\n$\r$\nTutto ciò che Jaris ha salvato su questo PC verrà eliminato: le conversazioni, le immagini, le impostazioni e i modelli scaricati. L'operazione è definitiva."
    LangString jarisUninstallText ${LANG_DUTCH} "U staat op het punt Jaris te verwijderen.$\r$\n$\r$\nAlles wat Jaris op deze pc heeft gezet, wordt gewist: uw gesprekken, afbeeldingen, instellingen en de gedownloade modellen. Dit kan niet ongedaan worden gemaakt."
    LangString jarisUninstallText ${LANG_DANISH} "Du er ved at afinstallere Jaris.$\r$\n$\r$\nAlt, hvad Jaris har lagt på denne pc, bliver slettet: dine samtaler, dine billeder, dine indstillinger og de hentede modeller. Det kan ikke fortrydes."
    LangString jarisUninstallText ${LANG_SWEDISH} "Du är på väg att avinstallera Jaris.$\r$\n$\r$\nAllt som Jaris har lagt på den här datorn raderas: dina konversationer, dina bilder, dina inställningar och de nedladdade modellerna. Det går inte att ångra."
    LangString jarisUninstallText ${LANG_NORWEGIAN} "Du er i ferd med å avinstallere Jaris.$\r$\n$\r$\nAlt Jaris har lagt på denne PC-en, blir slettet: samtalene dine, bildene dine, innstillingene dine og de nedlastede modellene. Dette kan ikke angres."
    LangString jarisUninstallText ${LANG_FINNISH} "Olet poistamassa Jarisin asennusta.$\r$\n$\r$\nKaikki, mitä Jaris on tallentanut tähän tietokoneeseen, poistetaan: keskustelut, kuvat, asetukset ja ladatut mallit. Toimintoa ei voi kumota."
    LangString jarisUninstallText ${LANG_RUSSIAN} "Вы собираетесь удалить Jaris.$\r$\n$\r$\nВсё, что Jaris сохранил на этом компьютере, будет удалено: ваши беседы, изображения, настройки и загруженные модели. Это действие необратимо."
    LangString jarisUninstallText ${LANG_PORTUGUESE} "Está prestes a desinstalar o Jaris.$\r$\n$\r$\nTudo o que o Jaris colocou neste PC será apagado: as suas conversas, as suas imagens, as suas definições e os modelos transferidos. Esta ação é definitiva."
    LangString jarisUninstallText ${LANG_PORTUGUESEBR} "Você está prestes a desinstalar o Jaris.$\r$\n$\r$\nTudo o que o Jaris colocou neste PC será apagado: suas conversas, suas imagens, suas configurações e os modelos baixados. Esta ação é definitiva."
    LangString jarisUninstallText ${LANG_POLISH} "Za chwilę odinstalujesz program Jaris.$\r$\n$\r$\nWszystko, co Jaris zapisał na tym komputerze, zostanie usunięte: rozmowy, obrazy, ustawienia i pobrane modele. Tej operacji nie można cofnąć."
    LangString jarisUninstallText ${LANG_UKRAINIAN} "Ви збираєтеся видалити Jaris.$\r$\n$\r$\nУсе, що Jaris зберіг на цьому комп'ютері, буде видалено: ваші розмови, зображення, налаштування та завантажені моделі. Цю дію не можна скасувати."
    LangString jarisUninstallText ${LANG_CZECH} "Chystáte se odinstalovat Jaris.$\r$\n$\r$\nVše, co Jaris do tohoto počítače uložil, bude smazáno: vaše konverzace, obrázky, nastavení i stažené modely. Tuto akci nelze vrátit zpět."
    LangString jarisUninstallText ${LANG_SLOVAK} "Chystáte sa odinštalovať Jaris.$\r$\n$\r$\nVšetko, čo Jaris do tohto počítača uložil, bude vymazané: vaše konverzácie, obrázky, nastavenia aj stiahnuté modely. Túto akciu nemožno vrátiť späť."
    LangString jarisUninstallText ${LANG_HUNGARIAN} "A Jaris eltávolítására készül.$\r$\n$\r$\nMinden törlődik, amit a Jaris erre a számítógépre mentett: a beszélgetései, a képei, a beállításai és a letöltött modellek. A művelet nem vonható vissza."
    LangString jarisUninstallText ${LANG_ARABIC} "أنت على وشك إلغاء تثبيت Jaris.$\r$\n$\r$\nسيُحذف كل ما وضعه Jaris على هذا الحاسوب: محادثاتك وصورك وإعداداتك والنماذج التي تم تنزيلها. لا يمكن التراجع عن هذا الإجراء."
    LangString jarisUninstallText ${LANG_TURKISH} "Jaris'i kaldırmak üzeresiniz.$\r$\n$\r$\nJaris'in bu bilgisayara kaydettiği her şey silinecek: konuşmalarınız, görselleriniz, ayarlarınız ve indirilen modeller. Bu işlem geri alınamaz."
    LangString jarisUninstallText ${LANG_THAI} "คุณกำลังจะถอนการติดตั้ง Jaris$\r$\n$\r$\nทุกอย่างที่ Jaris เก็บไว้ในพีซีเครื่องนี้จะถูกลบ: การสนทนา รูปภาพ การตั้งค่า และโมเดลที่ดาวน์โหลดไว้ การดำเนินการนี้ไม่สามารถย้อนกลับได้"
    LangString jarisUninstallText ${LANG_VIETNAMESE} "Bạn sắp gỡ cài đặt Jaris.$\r$\n$\r$\nMọi thứ Jaris đã lưu trên máy tính này sẽ bị xóa: các cuộc trò chuyện, hình ảnh, cài đặt và các mô hình đã tải xuống. Không thể hoàn tác thao tác này."

    ; Le programme est effacé : le dossier de Jaris qui le contenait l'est aussi, seulement s'il est vide (RMDir sans /r).
    Function un.onUninstSuccess
      ${If} $jarisParentIsRoot == "1"
        SetOutPath $TEMP
        RMDir "$INSTDIR\.."
      ${EndIf}
    FunctionEnd
  !macroend
!endif
