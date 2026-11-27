const ATLAS_THEMES = [
  {
    id: "occupation_polygons",
    label: "Occupation Composition",
    fgbPath: "data/villages_HLdistrict_polygons.fgb",
    csvPath: "data/villages_HLdistrict_polygons.csv",
    idField: "villagecode",
    nameField: "Village", // Falls back to village_name, idField, or "Village"
    minRadiusMeters: 50,
    maxRadiusMeters: 300,
    minPixelClamp: 3,
    onlyPositiveTotal: true,
    fields: [
      { key: "Administration", label: "Administration", color: "#2563eb" },
      { key: "Agriculture & Extraction", label: "Agriculture & Extraction", color: "#16a34a" },
      { key: "Construction Workers", label: "Construction Workers", color: "#f59e0b" },
      { key: "Craft Production", label: "Craft Production", color: "#f29ad1" },
      { key: "Food Production", label: "Food Production", color: "#a39f6e" },
      { key: "Police & Military", label: "Police & Military", color: "#b29f8a" },
      { key: "Ritual & Religious", label: "Ritual & Religious", color: "#f8e6ab" },
      { key: "Services (Urban, Personal, Transport)", label: "Services (Urban, Personal, Transport)", color: "#d98abc" },
      { key: "Trade & Retail (Small Commerce)", label: "Trade & Retail (Small Commerce)", color: "#abc421" },
      { key: "Wage Labor", label: "Wage Labor", color: "#892716" },
      { key: "Other/No Occupation", label: "Other/No Occupation", color: "#294816" }
    ]
  },
  {
    id: "core_sectors_polygons",
    label: "Gender Distribution",
    fgbPath: "data/villages_nuclei.fgb",
    csvPath: "data/villages_nuclei_genderdistribution.csv",
    idField: "villagecode",
    nameField: "Village",
    minRadiusMeters: 50,
    maxRadiusMeters: 300,
    minPixelClamp: 3,
    onlyPositiveTotal: true,
    fields: [
      { key: "Registered man", label: "Registered man", color: "#15803d" },
      { key: "Elderlies, women and children", label: "Elderlies, women and children", color: "#db2777" }
    ]
  }
  // Example for a points geometry later:
  // {
  //   id: "occupation_points",
  //   label: "Occupation Composition (Points)",
  //   fgbPath: "data/villages_HLdistrict_points.fgb",
  //   csvPath: "data/villages_HLdistrict_polygons.csv",
  //   idField: "villagecode",
  //   minRadius: 10,
  //   maxRadius: 26,
  //   fields: [ ... ]
  // }
];