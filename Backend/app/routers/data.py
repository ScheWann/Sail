from fastapi import APIRouter, HTTPException, Query
from pathlib import Path
import pandas as pd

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
                "symbol": gene['Symbol'],
                "chromosome": f"chr{gene['Chromosome']}",
                "start": int(gene['Begin']),
                "end": int(gene['End']),
                "orientation": gene['Orientation'],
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
