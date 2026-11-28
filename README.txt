SHERZ — desktop layout restored (one file: public/sherz-modern.css)

Replace public/sherz-modern.css, then rebuild the app only if you test on the phone
(sync-web, cap sync, assembleDebug). On the PC just refresh the page (Ctrl+F5).

  701px and wider (PC, laptop, any mouse window):  classic header — SHERZ + mode on the left;
                                                   Menu · status · Brain on the right, with labels.
  700px and narrower, and touch tablets:           compact header — hamburger left, brain icon right,
                                                   44px tap targets.
  Touch laptop at full width:                      desktop layout (width decides, not touch alone).

Only the header and the 44px touch-size rules changed; everything else in the file is untouched.
