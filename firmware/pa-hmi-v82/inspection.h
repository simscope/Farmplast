// Screen methods for a live web observer. Keep the original V8.2 inspectors,
// navigation and charts. New firmware actions are denied by default.
static bool inspectionAction(Act cmd) {
    switch (cmd) {
    case OpenMachine: case OpenMix: case OpenRecipe: case OpenTank:
    case OpenSilo: case OpenValve: case OpenPump: case OpenBus:
    case ChangeTab: case Close: case Service: case ServiceTab:
    case TimeScale: case TrendSeries: case AlarmFilter: case LogMove:
        return true;
    default:
        return false;
    }
}

// Render selected mode and confirmed settings as values, not as commands.
void inspectionValue(int x, int y, int w, int h, const char *label, C accent, int size) {
    frame(x, y, w, h, ink, accent ? accent : stroke);
    center(x+w/2, y+h/2, label, size, accent ? accent : text2, w-18);
}
void inspectionButton(int x, int y, int w, int h, const char *label, Act cmd, C accent, int size) {
    switch (cmd) {
    case SwitchMixer:
        if (accent) inspectionValue(674,102,391,60,label,accent,size);
        break;
    case MachineEnable:
        if (accent) inspectionValue(147,248,988,68,label,accent,size);
        break;
    case AutoTank: case Source: case Endless:
        inspectionValue(x,y,w,h,label,accent,size);
        break;
    case Nothing:
        if (page == TankPage || (page == AlarmPage && y > 700))
            inspectionValue(x,y,w,h,label,0,size);
        break;
    default: break;
    }
}
void inspectionFooter() {
    box(130,608,1020,2,stroke);
    text(143,664,"Live · Read only",21,sky);
    center(587,664,fmt("PLC revision  %s",number(plcRevision)),19,text2,410);
    btn(813,630,318,67,tr(labels::done),Close,0,sky);
}
void inspectionPermit() {
    const auto status = !p1Data() ? "Input unavailable" :
                         permit(unit) ? "Fill permitted" : "No fill permit";
    text(148,542,fmt("DI%d  ·  %s",unit+1,status),22,permit(unit)?mint:text2);
    end(1130,542,plcTimer(unit),22,sky,470);
}
void inspectionValve(bool known, bool manual) {
    if (known) {
        inspectionValue(145,451,421,78,manual ? "Manual" : "Automatic",manual ? gold : sky,23);
        end(1130,490,p1Status(),22,p1Color(),530);
    }
    text(147,572,unit>=5 ? "This valve has no assigned PLC output." :
         known ? "Valve position feedback is unavailable." : "Output data unavailable.",19,text2,0,982);
}
void inspectionPump(bool known) {
    if (known) {
        inspectionValue(618,211,516,84,manualPump() ? "Manual" : "Automatic",manualPump() ? gold : sky,24);
        center(876,371,p1Status(),23,p1Color(),512);
        center(876,469,link.process.tankQueued ? "Tank request queued" : "P1  ·  DO6",21,text2,512);
    } else center(876,371,unit ? "Pump P2 is unassigned" : "No data",22,text2,512);
    text(142,585,"The display shows the PLC command. Pump feedback is unavailable.",18,text2,0,1000);
}
