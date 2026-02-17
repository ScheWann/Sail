from fastapi import APIRouter, HTTPException, Query
from pathlib import Path
import pandas as pd
import numpy as np

router = APIRouter()

# Get the base directory
BASE_DIR = Path(__file__).resolve().parent.parent.parent.parent
DATA_DIR = BASE_DIR / "Data" / "Example"
GENE_LIST_FILE = BASE_DIR / "Data" / "gene_list.csv"

@router.get("/sample")
async def get_sample_data(
    cell_line: str = Query(..., description="Cell line name (e.g., Calu3)"),
    chrId: str = Query(..., description="Chromosome ID (e.g., chr8)"),
    start_value: int = Query(..., description="Start position (e.g., 127200000)"),
    end_value: int = Query(..., description="End position (e.g., 127750000)"),
    sampleId: int = Query(..., description="Sample ID to filter the data")
):
    """
    Get sample data by matching cell line, chromosome, and position range.
    Returns data for the specified sampleId.
    """
    try:
        # Construct filename from parameters
        # Format: {cell_line}_{chrId}_{start_value}_{end_value}_original_position.csv
        filename = f"{cell_line}_{chrId}_{start_value}_{end_value}_original_position.csv"
        file_path = DATA_DIR / filename
        
        # Check if file exists
        if not file_path.exists():
            raise HTTPException(
                status_code=404, 
                detail=f"Data file not found: {filename}"
            )
        
        # Read CSV file
        df = pd.read_csv(file_path)
        
        sample_data = df[df['sampleid'] == sampleId]
        
        if sample_data.empty:
            raise HTTPException(
                status_code=404,
                detail=f"No data found for sampleId: {sampleId}"
            )
        
        columns_to_return = ['pid', 'cell_line', 'chrid', 'sampleid', 
                            'start_value', 'end_value', 'x', 'y', 'z']
        
        # Filter only existing columns
        available_columns = [col for col in columns_to_return if col in sample_data.columns]
        result_df = sample_data[available_columns]
        
        # Rename columns to camelCase for frontend
        result_df = result_df.rename(columns={
            'chrid': 'chrId',
            'sampleid': 'sampleId'
        })
        
        result_data = result_df.to_dict(orient='records')
        
        return {
            "success": True,
            "filename": filename,
            "sampleId": sampleId,
            "count": len(result_data),
            "data": result_data
        }
        
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/genes")
async def get_genes_list(
    chrId: str = Query(..., description="Chromosome ID (e.g., chr8)"),
    start_value: int = Query(..., description="Start position (e.g., 127200000)"),
    end_value: int = Query(..., description="End position (e.g., 127750000)")
):
    """
    Get list of genes that overlap with the specified genomic region.
    Returns genes whose positions intersect with the given chromosome region.
    """
    try:
        # Check if gene list file exists
        if not GENE_LIST_FILE.exists():
            raise HTTPException(
                status_code=404,
                detail="Gene list file not found"
            )
        
        # Read gene list CSV file
        df = pd.read_csv(GENE_LIST_FILE, sep="\t")
        
        # Convert chrId format (remove 'chr' prefix for matching)
        chr_number = chrId.replace('chr', '') if chrId.startswith('chr') else chrId
        
        # Filter by chromosome
        chr_filtered = df[df['Chromosome'].astype(str) == chr_number]
        
        if chr_filtered.empty:
            return {
                "success": True,
                "chromosome": chrId,
                "region": f"{start_value}-{end_value}",
                "count": 0,
                "genes": []
            }
        
        # Filter genes that overlap with the specified region
        # A gene overlaps if: gene_start <= region_end and gene_end >= region_start
        overlapping_genes = chr_filtered[
            (chr_filtered['Begin'] <= end_value) & 
            (chr_filtered['End'] >= start_value)
        ]
        
        # Prepare response data
        genes_list = []
        for _, gene in overlapping_genes.iterrows():
            genes_list.append({
                "symbol": str(gene['Symbol']),
                "chromosome": f"chr{gene['Chromosome']}",
                "start": int(gene['Begin']),
                "end": int(gene['End']),
                "orientation": str(gene['Orientation']),
                "length": int(gene['End']) - int(gene['Begin'])
            })
        
        # Sort by start position
        genes_list.sort(key=lambda x: x['start'])
        
        return {
            "success": True,
            "chromosome": chrId,
            "region": f"{start_value}-{end_value}",
            "count": len(genes_list),
            "genes": genes_list
        }
        
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/gene-position")
async def get_gene_position(
    cell_line: str = Query(..., description="Cell line name (e.g., Calu3)"),
    chrId: str = Query(..., description="Chromosome ID (e.g., chr8)"),
    start_value: int = Query(..., description="Start position (e.g., 127200000)"),
    end_value: int = Query(..., description="End position (e.g., 127750000)"),
    sampleId: int = Query(..., description="Sample ID to filter the data"),
    gene_name: str = Query(..., description="Gene symbol to locate"), 
    tss_mode: bool = Query(False, description="If true, only show TSS position; if false, show full gene region"),
    resolution: int = Query(5000, description="Genomic resolution in bp (default: 5000)")
):
    """
    Get bead indices that correspond to a specific gene's position.
    Based on the logic from gene_location.ipynb.
    """
    try:
        # 1. Load position data
        filename = f"{cell_line}_{chrId}_{start_value}_{end_value}_original_position.csv"
        file_path = DATA_DIR / filename
        
        if not file_path.exists():
            raise HTTPException(
                status_code=404,
                detail=f"Position data file not found: {filename}"
            )
        
        df_pos = pd.read_csv(file_path)
        
        # Filter by sample
        sample_data = df_pos[
            (df_pos["cell_line"] == cell_line) &
            (df_pos["chrid"] == chrId) &
            (df_pos["sampleid"] == sampleId)
        ][["start_value", "end_value", "x", "y", "z"]].copy()
        
        if sample_data.empty:
            raise HTTPException(
                status_code=404,
                detail=f"No position data found for sample {sampleId}"
            )
        
        # Sort by genomic position and add bin index
        sample_data = sample_data.sort_values("start_value").reset_index(drop=True)
        sample_data["bin_idx"] = sample_data.index
        
        # 2. Load gene annotation
        if not GENE_LIST_FILE.exists():
            raise HTTPException(
                status_code=404,
                detail="Gene list file not found"
            )
        
        df_gene = pd.read_csv(GENE_LIST_FILE, sep="\t")
        df_gene.columns = df_gene.columns.str.strip()
        
        # Convert chromosome format
        chr_clean = chrId.replace("chr", "")
        df_gene["Chromosome"] = df_gene["Chromosome"].astype(str)
        
        # Find the gene
        gene_row = df_gene[
            (df_gene["Chromosome"] == chr_clean) &
            (df_gene["Symbol"] == gene_name)
        ]
        
        if gene_row.empty:
            raise HTTPException(
                status_code=404,
                detail=f"Gene '{gene_name}' not found in chromosome {chrId}"
            )
        
        gene_row = gene_row.iloc[0]
        gene_begin = int(gene_row["Begin"])
        gene_end = int(gene_row["End"])
        orientation = str(gene_row["Orientation"])
        
        # 3. Calculate gene bin indices
        relative_begin = gene_begin - start_value
        relative_end = gene_end - start_value
        
        bin_start = int(np.floor(max(relative_begin, 0) / resolution))
        # For end position, use floor but ensure we extend to cover the full gene range
        bin_end = int(np.floor(max(relative_end, 0) / resolution)) + 1
        
        if tss_mode:
            # TSS mode: get only the TSS position
            if orientation == "plus":
                gene_bins = [bin_start]
            elif orientation == "minus":
                # For minus strand, TSS is at the end position
                tss_bin = int(np.floor(max(relative_end, 0) / resolution))
                gene_bins = [tss_bin]
            else:
                raise HTTPException(
                    status_code=400,
                    detail=f"Unknown gene orientation: {orientation}"
                )
        else:
            # Full gene mode: get all bins in gene region  
            gene_bins = list(range(bin_start, bin_end + 1))
        
        # Filter bins that exist in the data
        valid_bins = [int(b) for b in gene_bins if b in sample_data["bin_idx"].values]
        
        if len(valid_bins) == 0:
            return {
                "success": True,
                "gene_name": gene_name,
                "chromosome": chrId,
                "tss_mode": tss_mode,
                "gene_start": gene_begin,
                "gene_end": gene_end,
                "orientation": orientation,
                "bin_indices": [],
                "positions": [],
                "message": "Gene does not overlap with the selected genomic region"
            }
        
        # Get 3D positions for valid bins
        gene_positions = sample_data[sample_data["bin_idx"].isin(valid_bins)]
        
        positions_list = []
        for _, pos in gene_positions.iterrows():
            positions_list.append({
                "bin_idx": int(pos["bin_idx"]),
                "x": float(pos["x"]),
                "y": float(pos["y"]),
                "z": float(pos["z"]),
                "genomic_start": int(pos["start_value"]),
                "genomic_end": int(pos["end_value"])
            })
        
        return {
            "success": True,
            "gene_name": str(gene_name),
            "chromosome": str(chrId),
            "tss_mode": bool(tss_mode),
            "gene_start": int(gene_begin),
            "gene_end": int(gene_end),
            "orientation": str(orientation),
            "bin_indices": valid_bins,
            "positions": positions_list,
            "count": int(len(valid_bins))
        }
        
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
