import pandas as pd
from mlxtend.frequent_patterns import apriori, association_rules


def generar_reglas_apriori(
    df: pd.DataFrame,
    min_support: float = 0.05,
    min_lift: float = 1.0,
    max_antecedentes: int | None = None,
    consecuente_unico: bool = False,
    lift_minimo_regla: float | None = None,
) -> pd.DataFrame:
    """
    Genera reglas de asociación Apriori a partir del historial de compras.

    Por defecto mantiene el comportamiento del motor productivo. El benchmark
    puede acotar las reglas al embudo táctico del notebook (antecedente máximo,
    un único consecuente y lift mínimo de la regla) para evitar una explosión
    combinatoria sin cambiar el resto del pipeline.
    """
    columnas_vacias = ['antecedents', 'consequents', 'confidence', 'lift', 'support']
    if df is None or df.empty:
        return pd.DataFrame(columns=columnas_vacias)

    cesta = df.groupby(['cliente_id', 'producto'])['cantidad'].sum().unstack().reset_index().fillna(0)
    cesta_bool = (cesta.drop('cliente_id', axis=1) > 0).astype(bool)

    if cesta_bool.empty:
        return pd.DataFrame(columns=columnas_vacias)

    itemsets_frecuentes = apriori(cesta_bool, min_support=min_support, use_colnames=True)
    if itemsets_frecuentes.empty:
        return pd.DataFrame(columns=columnas_vacias)

    # Una regla táctica (<= N antecedentes y 1 consecuente) proviene de un
    # itemset de tamaño <= N + 1. Prefiltramos para no materializar reglas
    # combinatorias que después se descartarían.
    if max_antecedentes is not None and consecuente_unico:
        itemsets_frecuentes = itemsets_frecuentes[
            itemsets_frecuentes['itemsets'].apply(len) <= max_antecedentes + 1
        ]
        if itemsets_frecuentes.empty:
            return pd.DataFrame(columns=columnas_vacias)

    reglas = association_rules(itemsets_frecuentes, metric="lift", min_threshold=min_lift)

    if max_antecedentes is not None and not reglas.empty:
        reglas = reglas[reglas['antecedents'].apply(len) <= max_antecedentes]
    if consecuente_unico and not reglas.empty:
        reglas = reglas[reglas['consequents'].apply(len) == 1]
    if lift_minimo_regla is not None and not reglas.empty:
        reglas = reglas[reglas['lift'] >= lift_minimo_regla]

    if reglas.empty:
        return pd.DataFrame(columns=columnas_vacias)
    return reglas
