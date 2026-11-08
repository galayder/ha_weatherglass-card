// Generates scene.rml (run: node tools/generate.mjs > scene.rml). scene.rml is the
// file Rive builds; edit this generator, not scene.rml, so the five day columns
// and per-condition art stay consistent.
const CONDS = ["sunny","clearNight","partlyCloudy","cloudy","fog","rainy","pouring","snowy","snowyRainy","hail","lightning","lightningRainy","windy","windyVariant","exceptional"];
const condId = (c) => `0:${801 + CONDS.indexOf(c)}`;
const WHITE = "FFFFFFFF";
const text = (id, styleId, name, size, color, path, literal) => `
<Text name="${name}" id="${id}">
    <LayoutParticipant layoutWidthScaleType="hug" layoutHeightScaleType="hug" name="${name} Layout"/>
    <TextStylePaint fontSize="${size}" fontAssetId="0:900" name="${name} Style" id="${styleId}">
        <Fill name="Fill"><SolidColor colorValue="${color}" name="C"/></Fill>
    </TextStylePaint>
    <TextValueRun styleId="${styleId}" text="${literal}" name="${name} Run">
        <DataBindContext sourcePathIds="${path}" propertyKey="268"/>
    </TextValueRun>
</Text>`;
const days = [
  ["Sun","3.9°","3.7°","cloudy"],["Mon","7.3°","2.3°","cloudy"],["Tue","7.3°","2.2°","sunny"],
  ["Wed","7.1°","3.5°","cloudy"],["Thu","7.3°","3.6°","cloudy"],
];
const dayCol = (i) => {
  const b = 100 + i * 10, p = `0:600-0:${610 + i}`;
  return `
<LayoutComponent clip="false" styleId="0:${b + 1}" name="Day ${i}" id="0:${b}">
    <LayoutComponentStyle flexDirectionValue="column" layoutAlignmentType="topCenter"
        gapVertical="6" layoutWidthScaleType="fill" layoutHeightScaleType="hug" name="Day ${i} Style" id="0:${b + 1}"/>
    <DataBindContext sourcePathIds="${p}-0:705" propertyKey="18" converterId="0:850"/>
    ${text(`0:${b + 2}`, `0:${b + 3}`, `Day ${i} Name`, 13, WHITE, `${p}-0:701`, `D${i}NAME`)}
    <LayoutComponent clip="false" width="26" height="26" styleId="0:${b + 5}" name="Day ${i} Icon" id="0:${b + 4}">
        <LayoutComponentStyle layoutWidthScaleType="fixed" layoutHeightScaleType="fixed" cornerRadiusTL="13" cornerRadiusTR="13" cornerRadiusBL="13" cornerRadiusBR="13" name="Day ${i} Icon Style" id="0:${b + 5}"/>
        <Fill name="Fill"><SolidColor colorValue="40FFFFFF" name="C"/></Fill>
    </LayoutComponent>
    ${text(`0:${b + 6}`, `0:${b + 7}`, `Day ${i} High`, 13, WHITE, `${p}-0:702`, `D${i}HI`)}
    ${text(`0:${b + 8}`, `0:${b + 9}`, `Day ${i} Low`, 13, "BFFFFFFF", `${p}-0:703`, `D${i}LO`)}
</LayoutComponent>`;
};
const out = `<Rive version="1" kind="fragment">
<Artboard defaultStateMachineId="0:7" styleId="0:5" viewModelId="0:600" viewModelInstanceId="0:650" width="400" height="230" name="Weather" id="0:2">
    <LayoutComponentStyle name="Artboard Style" id="0:5"/>

    <LayoutComponent clip="true" width="400" height="230" styleId="0:21" name="Card" id="0:20">
        <LayoutComponentStyle flexDirectionValue="column" layoutAlignmentType="spaceBetweenStart"
            paddingLeft="16" paddingRight="16" paddingTop="16" paddingBottom="16"
            cornerRadiusTL="12" cornerRadiusTR="12" cornerRadiusBL="12" cornerRadiusBR="12"
            layoutWidthScaleType="fill" layoutHeightScaleType="fill" name="Card Style" id="0:21"/>
        <Fill name="Background"><SolidColor colorValue="FF4A5868" name="C"/></Fill>

        <LayoutComponent clip="false" styleId="0:31" name="Top Row" id="0:30">
            <LayoutComponentStyle flexDirectionValue="row" layoutAlignmentType="centerLeft" gapHorizontal="14"
                layoutWidthScaleType="fill" layoutHeightScaleType="hug" name="Top Row Style" id="0:31"/>
            <LayoutComponent clip="false" width="56" height="44" styleId="0:33" name="Main Icon" id="0:32">
                <LayoutComponentStyle layoutWidthScaleType="fixed" layoutHeightScaleType="fixed"
                    cornerRadiusTL="22" cornerRadiusTR="22" cornerRadiusBL="22" cornerRadiusBR="22" name="Main Icon Style" id="0:33"/>
                <Fill name="Fill"><SolidColor colorValue="40FFFFFF" name="C"/></Fill>
            </LayoutComponent>
            <LayoutComponent clip="false" styleId="0:35" name="Title" id="0:34">
                <LayoutComponentStyle flexDirectionValue="column" layoutAlignmentType="centerLeft" gapVertical="2"
                    layoutWidthScaleType="fill" layoutHeightScaleType="hug" name="Title Style" id="0:35"/>
                ${text("0:40", "0:41", "Condition", 24, WHITE, "0:600-0:603", "CONDITION")}
                ${text("0:42", "0:43", "Location", 14, "D9FFFFFF", "0:600-0:604", "LOCATION")}
            </LayoutComponent>
            <LayoutComponent clip="false" styleId="0:37" name="Temperature Block" id="0:36">
                <LayoutComponentStyle flexDirectionValue="column" layoutAlignmentType="centerRight" gapVertical="2"
                    layoutWidthScaleType="hug" layoutHeightScaleType="hug" name="Temperature Block Style" id="0:37"/>
                ${text("0:44", "0:45", "Temperature", 32, WHITE, "0:600-0:605", "TEMP")}
                ${text("0:46", "0:47", "High Low", 13, "D9FFFFFF", "0:600-0:606", "HILO")}
            </LayoutComponent>
        </LayoutComponent>

        <LayoutComponent clip="false" styleId="0:51" name="Days" id="0:50">
            <LayoutComponentStyle flexDirectionValue="row" layoutAlignmentType="topCenter"
                layoutWidthScaleType="fill" layoutHeightScaleType="hug" name="Days Style" id="0:51"/>
            ${[1, 2, 3, 4, 5].map(dayCol).join("\n")}
        </LayoutComponent>
    </LayoutComponent>

    <StateMachine name="Weather SM" id="0:7">
        <StateMachineLayer name="Base" id="0:8">
            <AnyState x="200" y="-120"/>
            <ExitState x="400" y="-120"/>
            <EntryState><StateTransition stateToId="0:12"/></EntryState>
            <AnimationState x="200" animationId="0:6" id="0:12"/>
        </StateMachineLayer>
    </StateMachine>
    <LinearAnimation loopValue="loop" duration="60" name="Idle" id="0:6"/>
</Artboard>

<FontAsset file="fonts/Roboto.ttf" exportTypeValue="referenced" name="Roboto" id="0:900"/>

<DataConverterToNumber name="Bool To Opacity" id="0:850"/>

<DataEnumCustom name="Condition" id="0:800">
${CONDS.map((c, i) => `    <DataEnumValue key="${c}" value="${c}" id="0:${801 + i}"/>`).join("\n")}
</DataEnumCustom>

<ViewModel defaultInstanceId="0:711" name="Day" id="0:700">
    <ViewModelPropertyString name="name" id="0:701"/>
    <ViewModelPropertyString name="high" id="0:702"/>
    <ViewModelPropertyString name="low" id="0:703"/>
    <ViewModelPropertyEnumCustom enumId="0:800" name="condition" id="0:704"/>
    <ViewModelPropertyBoolean name="visible" id="0:705"/>
${days.map(([n, h, l, c], i) => `    <ViewModelInstance exports="true" name="Day ${i + 1}" id="0:${711 + i}">
        <ViewModelInstanceString propertyValue="${n}" viewModelPropertyId="0:701"/>
        <ViewModelInstanceString propertyValue="${h}" viewModelPropertyId="0:702"/>
        <ViewModelInstanceString propertyValue="${l}" viewModelPropertyId="0:703"/>
        <ViewModelInstanceEnum propertyValue="${condId(c)}" viewModelPropertyId="0:704"/>
        <ViewModelInstanceBoolean propertyValue="true" viewModelPropertyId="0:705"/>
    </ViewModelInstance>`).join("\n")}
</ViewModel>

<ViewModel defaultInstanceId="0:650" name="Weather" id="0:600">
    <ViewModelPropertyEnumCustom enumId="0:800" name="condition" id="0:601"/>
    <ViewModelPropertyBoolean name="isNight" id="0:602"/>
    <ViewModelPropertyString name="conditionLabel" id="0:603"/>
    <ViewModelPropertyString name="location" id="0:604"/>
    <ViewModelPropertyString name="temperature" id="0:605"/>
    <ViewModelPropertyString name="highLow" id="0:606"/>
${[1, 2, 3, 4, 5].map((i) => `    <ViewModelPropertyViewModel viewModelReferenceId="0:700" name="day${i}" id="0:${610 + i}"/>`).join("\n")}
    <ViewModelPropertyTrigger name="reveal" id="0:620"/>
    <ViewModelInstance exports="true" name="Default" id="0:650">
        <ViewModelInstanceEnum propertyValue="${condId("cloudy")}" viewModelPropertyId="0:601"/>
        <ViewModelInstanceBoolean propertyValue="false" viewModelPropertyId="0:602"/>
        <ViewModelInstanceString propertyValue="Cloudy" viewModelPropertyId="0:603"/>
        <ViewModelInstanceString propertyValue="Home" viewModelPropertyId="0:604"/>
        <ViewModelInstanceString propertyValue="3.9 °C" viewModelPropertyId="0:605"/>
        <ViewModelInstanceString propertyValue="3.9 °C / 3.7 °C" viewModelPropertyId="0:606"/>
${[1, 2, 3, 4, 5].map((i) => `        <ViewModelInstanceViewModel propertyValue="0:${710 + i}" viewModelPropertyId="0:${610 + i}"/>`).join("\n")}
    </ViewModelInstance>
</ViewModel>
</Rive>
`;
process.stdout.write(out);
